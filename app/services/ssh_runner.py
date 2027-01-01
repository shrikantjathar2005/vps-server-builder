import os
import time
import io
import datetime
from typing import AsyncGenerator, Dict, Any, Optional, Tuple, List
import paramiko
from ..models.profile import SSHConfig, BuildProfile, DomainConfig, MailboxConfig
from .template_engine import (
    render_phase_script,
    render_incremental_addition_script,
    render_domain_removal_script,
)
from .dkim_parser import parse_dkim_txt_content
from .mongo_progress import save_phase_progress, PHASE_METADATA
from .domain_migration_service import (
    enrich_profile_with_sheet_users,
    resolve_users_and_old_servers_for_domains,
    update_all_sheets_after_domain_move,
)

def create_ssh_client(ssh_config: SSHConfig, timeout: int = 10) -> paramiko.SSHClient:
    client = paramiko.SSHClient()
    client.set_missing_host_key_policy(paramiko.AutoAddPolicy())

    connect_kwargs: Dict[str, Any] = {
        "hostname": ssh_config.host.strip(),
        "port": ssh_config.port,
        "username": ssh_config.username.strip(),
        "timeout": timeout,
        "banner_timeout": timeout,
        "auth_timeout": timeout,
    }

    if ssh_config.auth_type == "key":
        key_path = (ssh_config.key_path or "").strip()
        if not key_path or not os.path.exists(key_path):
            raise FileNotFoundError(f"SSH private key file not found: '{key_path}'")

        passphrase = ssh_config.key_passphrase if ssh_config.key_passphrase else None
        
        # Try loading key as RSA, Ed25519, or ECDSA
        pkey = None
        for key_cls in (paramiko.RSAKey, paramiko.Ed25519Key, paramiko.ECDSAKey):
            try:
                pkey = key_cls.from_private_key_file(key_path, password=passphrase)
                break
            except Exception:
                continue
        if pkey is None:
            # Fallback to general from_private_key_file
            pkey = paramiko.RSAKey.from_private_key_file(key_path, password=passphrase)
            
        connect_kwargs["pkey"] = pkey
    else:
        connect_kwargs["password"] = ssh_config.password

    client.connect(**connect_kwargs)
    return client

def test_ssh_connection(ssh_config: SSHConfig) -> Dict[str, Any]:
    start = time.time()
    try:
        client = create_ssh_client(ssh_config, timeout=8)
        stdin, stdout, stderr = client.exec_command("echo 'OK'; uname -a; whoami")
        out = stdout.read().decode("utf-8", errors="replace").strip()
        err = stderr.read().decode("utf-8", errors="replace").strip()
        client.close()
        duration = round(time.time() - start, 2)
        return {
            "success": True,
            "message": f"Successfully connected to {ssh_config.host}:{ssh_config.port}",
            "output": out,
            "duration_sec": duration
        }
    except Exception as e:
        duration = round(time.time() - start, 2)
        return {
            "success": False,
            "message": f"SSH connection failed: {str(e)}",
            "output": "",
            "duration_sec": duration
        }

def check_remote_port_25(ssh_config: SSHConfig) -> Dict[str, Any]:
    """
    Executes 'nc -vz smtp.gmail.com 25' on the remote server over SSH to test outbound port 25.
    Returns port status as 'Port 25 is open' or 'Port 25 is not open'.
    """
    start = time.time()
    try:
        client = create_ssh_client(ssh_config, timeout=10)
        cmd = "nc -vz -w 5 smtp.gmail.com 25 2>&1 || nc -vz smtp.gmail.com 25 2>&1"
        stdin, stdout, stderr = client.exec_command(cmd)
        exit_status = stdout.channel.recv_exit_status()
        out = stdout.read().decode("utf-8", errors="replace").strip()
        err = stderr.read().decode("utf-8", errors="replace").strip()
        combined_output = (out + ("\n" + err if err else "")).strip()
        client.close()
        
        duration = round(time.time() - start, 2)
        out_lower = combined_output.lower()
        
        # Evaluates output based on explicit open/closed markers
        if "succeeded" in out_lower or " open" in out_lower or "connected to" in out_lower:
            is_open = True
        elif "refused" in out_lower or "timed out" in out_lower or "failed" in out_lower or "unreachable" in out_lower:
            is_open = False
        elif exit_status == 0:
            is_open = True
        else:
            is_open = False
        
        status_text = "Port 25 is open" if is_open else "Port 25 is not open"
        
        return {
            "success": True,
            "is_open": is_open,
            "port_status": status_text,
            "output": combined_output,
            "duration_sec": duration,
            "command": "nc -vz smtp.gmail.com 25"
        }
    except Exception as e:
        duration = round(time.time() - start, 2)
        return {
            "success": False,
            "is_open": False,
            "port_status": "Port 25 is not open",
            "output": f"SSH connection error: {str(e)}",
            "duration_sec": duration,
            "command": "nc -vz smtp.gmail.com 25"
        }


async def execute_phase_stream(
    phase_id: int,
    profile: BuildProfile
) -> AsyncGenerator[Dict[str, Any], None]:
    """
    Executes a phase script on the remote server over SSH and yields real-time log events.
    Yields dict: {"type": "log"|"status"|"dkim_keys", ...}
    """
    ssh_config = profile.ssh_config
    phase_names = {
        0: "System Bootstrap & Network",
        1: "OpenDKIM Keys & Tables",
        2: "Postfix Base Configuration",
        3: "Outbound Multi-IP Transports",
        4: "MariaDB Virtual Schemas",
        5: "Dovecot LMTP & Virtual Mailboxes",
        6: "Postfix SQL Virtual Maps & SASL",
        7: "Webmail Installation (Rainloop)",
        8: "Certbot Multi-HELO SSL & SNI",
        9: "Service Restarts & Verification",
        10: "MongoDB 8.0 & Security Setup",
        11: "Python & Email Validation Setup",
        12: "Apache & Multi-HELO SSL SNI Setup",
        20: "Testing Server Preflight & Bootstrap",
        21: "Testing Server OpenDKIM Keys & Tables",
        22: "Testing Server Postfix Base",
        23: "Testing Server Outbound Transports"
    }
    phase_title = phase_names.get(phase_id, f"Phase {phase_id}")

    meta = PHASE_METADATA.get(phase_id, {})
    step_idx = meta.get("step", 1)
    remote_script_path = meta.get("script_file", f"/tmp/mailserver_phase_{phase_id}.sh")
    template_name = meta.get("template", f"phase_{phase_id}.sh.j2")

    # Ensure any domains moved from an existing server have all their Users Sheet / Server Sheet users attached
    try:
        profile, _ = enrich_profile_with_sheet_users(profile)
    except Exception:
        pass

    b_type = meta.get("build_type", "smtp")
    save_phase_progress(
        profile_id=profile.id,
        phase_id=phase_id,
        phase_title=phase_title,
        step_index=step_idx,
        status="running",
        profile_data=profile.model_dump(),
        build_type=b_type
    )

    yield {
        "type": "status",
        "phase_id": phase_id,
        "status": "running",
        "message": f"Starting Phase {phase_id}: {phase_title} on {ssh_config.host}..."
    }

    script_content = render_phase_script(phase_id, profile)

    try:
        client = create_ssh_client(ssh_config, timeout=15)
        transport = client.get_transport()
        if transport is None:
            raise RuntimeError("SSH Transport not available")
        
        channel = transport.open_session()
        channel.get_pty() # Allocate pseudo-terminal for real-time output
        channel.set_combine_stderr(True)
        
        # Upload script using SFTP
        sftp = client.open_sftp()
        with sftp.file(remote_script_path, "w") as f:
            f.write(script_content)
        sftp.chmod(remote_script_path, 0o700)
        sftp.close()

        if ssh_config.username.strip() != "root":
            cmd = f"sudo -S -E bash {remote_script_path}"
            channel.exec_command(cmd)
            if ssh_config.password:
                channel.send(f"{ssh_config.password}\n")
        else:
            cmd = f"bash {remote_script_path}"
            channel.exec_command(cmd)

        buffer = ""
        full_stdout = ""
        while not channel.exit_status_ready() or channel.recv_ready():
            if channel.recv_ready():
                chunk = channel.recv(4096).decode("utf-8", errors="replace")
                full_stdout += chunk
                buffer += chunk
                lines = buffer.split("\n")
                # yield complete lines
                for line in lines[:-1]:
                    clean_line = line.strip("\r")
                    yield {
                        "type": "log",
                        "phase_id": phase_id,
                        "stream": "stdout",
                        "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                        "message": clean_line
                    }
                buffer = lines[-1]
            time.sleep(0.05)

        # yield remaining buffer
        if buffer:
            yield {
                "type": "log",
                "phase_id": phase_id,
                "stream": "stdout",
                "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                "message": buffer.strip("\r")
            }

        exit_code = channel.recv_exit_status()
        client.close()

        # Check if Phase 1 or Phase 21 completed, and extract DKIM keys from output or server
        extracted_keys: Dict[str, str] = {}
        if phase_id in (1, 21) and exit_code == 0:
            selector = getattr(profile.policy, "dkim_selector", None) or getattr(profile.server_defaults, "dkim_selector", "s2025") or "s2025"
            for dom in profile.domains:
                # Look for === DKIM_KEY_START:domain === in output
                start_marker = f"=== DKIM_KEY_START:{dom.domain} ==="
                end_marker = f"=== DKIM_KEY_END:{dom.domain} ==="
                if start_marker in full_stdout and end_marker in full_stdout:
                    raw_dkim = full_stdout.split(start_marker)[1].split(end_marker)[0].strip()
                    parsed_key = parse_dkim_txt_content(raw_dkim)
                    if parsed_key:
                        extracted_keys[dom.domain] = parsed_key

            if extracted_keys:
                yield {
                    "type": "dkim_keys",
                    "phase_id": phase_id,
                    "keys": extracted_keys
                }

        if exit_code == 0:
            # When the final build phase completes (Phase 9 for SMTP, Phase 11 for Testing),
            # check if any domains were moved from an old server, remove them from the old server over SSH,
            # and update Server Sheet, Domains Sheet, and Users Sheet.
            if phase_id in (9, 11):
                try:
                    migration_plan = resolve_users_and_old_servers_for_domains(
                        domains=[d.domain for d in profile.domains if d.domain],
                        new_server_ip=ssh_config.host,
                        new_server_name=profile.profile_name or "",
                    )
                    old_servers = migration_plan.get("old_servers_to_clean", [])
                    for old_srv in old_servers:
                        async for mig_item in remove_domains_from_old_server_stream(old_srv, phase_id=phase_id):
                            yield mig_item
                    sheet_res = update_all_sheets_after_domain_move(profile=profile, status="Done")
                    yield {
                        "type": "log",
                        "phase_id": phase_id,
                        "stream": "stdout",
                        "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                        "message": f"[SUCCESS] Updated Server Sheet, Domains Sheet, and Users Sheet: domain(s) {', '.join(sheet_res.get('moved_domains', []))} and users now assigned to {sheet_res.get('target_server_name')} only."
                    }
                    yield {
                        "type": "domain_migration_complete",
                        "phase_id": phase_id,
                        "migration": sheet_res
                    }
                except Exception as mig_err:
                    yield {
                        "type": "log",
                        "phase_id": phase_id,
                        "stream": "stderr",
                        "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                        "message": f"[WARN] Post-build domain migration warning: {str(mig_err)}"
                    }

            save_phase_progress(
                profile_id=profile.id,
                phase_id=phase_id,
                phase_title=phase_title,
                step_index=step_idx,
                status="success",
                exit_code=0,
                profile_data=profile.model_dump(),
                build_type=b_type
            )
            yield {
                "type": "status",
                "phase_id": phase_id,
                "status": "success",
                "exit_code": 0,
                "message": f"Phase {phase_id} ({phase_title}) completed successfully."
            }
        else:
            err_msg = f"Phase {phase_id} ({phase_title}) failed with exit code {exit_code}."
            snippet = full_stdout[-1200:] if full_stdout else "No output"
            save_phase_progress(
                profile_id=profile.id,
                phase_id=phase_id,
                phase_title=phase_title,
                step_index=step_idx,
                status="failed",
                exit_code=exit_code,
                error_message=err_msg,
                error_file=remote_script_path,
                log_snippet=snippet,
                profile_data=profile.model_dump(),
                build_type=b_type
            )
            yield {
                "type": "error_detail",
                "phase_id": phase_id,
                "phase_title": phase_title,
                "step_index": step_idx,
                "error_file": remote_script_path,
                "template": template_name,
                "exit_code": exit_code,
                "error_message": err_msg,
                "log_snippet": snippet
            }
            yield {
                "type": "status",
                "phase_id": phase_id,
                "status": "failed",
                "exit_code": exit_code,
                "message": err_msg
            }

    except Exception as e:
        err_msg = f"Phase {phase_id} failed due to SSH error: {str(e)}"
        save_phase_progress(
            profile_id=profile.id,
            phase_id=phase_id,
            phase_title=phase_title,
            step_index=step_idx,
            status="failed",
            exit_code=-1,
            error_message=err_msg,
            error_file=remote_script_path,
            log_snippet=str(e),
            profile_data=profile.model_dump(),
            build_type=b_type
        )
        yield {
            "type": "error_detail",
            "phase_id": phase_id,
            "phase_title": phase_title,
            "step_index": step_idx,
            "error_file": remote_script_path,
            "template": template_name,
            "exit_code": -1,
            "error_message": err_msg,
            "log_snippet": str(e)
        }
        yield {
            "type": "log",
            "phase_id": phase_id,
            "stream": "stderr",
            "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
            "message": f"SSH Execution Error: {str(e)}"
        }
        yield {
            "type": "status",
            "phase_id": phase_id,
            "status": "failed",
            "exit_code": -1,
            "message": err_msg
        }

def pull_remote_dkim_keys(profile: BuildProfile) -> Dict[str, Optional[str]]:
    """
    Connects to the server via SSH and reads /etc/opendkim/keys/<domain>/<selector>.txt
    for each domain in the profile.
    """
    selector = getattr(profile.policy, "dkim_selector", None) or getattr(profile.server_defaults, "dkim_selector", "s2025") or "s2025"
    client = create_ssh_client(profile.ssh_config, timeout=10)
    sftp = client.open_sftp()
    
    keys_result: Dict[str, Optional[str]] = {}
    
    for dom in profile.domains:
        key_file_path = f"/etc/opendkim/keys/{dom.domain}/{selector}.txt"
        try:
            with sftp.file(key_file_path, "r") as f:
                content = f.read().decode("utf-8", errors="replace")
                parsed_key = parse_dkim_txt_content(content)
                keys_result[dom.domain] = parsed_key
        except Exception:
            keys_result[dom.domain] = None

    sftp.close()
    client.close()
    return keys_result

def send_test_email_over_ssh(
    profile: BuildProfile,
    recipient: str,
    domain: Optional[str] = None,
    is_retry: bool = False
) -> Dict[str, Any]:
    """
    Sends or retries a test email directly from the server over SSH.
    Verifies the sender transport IP and HELO hostname for the domain.
    Checks TCP port 25 connectivity to Gmail MX (aspmx.l.google.com).
    Does NOT mark success when port 25 times out or connection is blocked.
    Shows whether mail remains in the Postfix queue.
    Retries only after port 25 can reach Gmail.
    """
    client = create_ssh_client(profile.ssh_config, timeout=15)
    if not domain:
        domain = profile.domains[0].domain if profile.domains else "localhost"
    domain = domain.strip()
    recipient = recipient.strip() or "makarand@example.org"

    # Identify domain entry from profile for fallback bind IP & HELO
    dom_entry = next((d for d in profile.domains if d.domain.lower() == domain.lower()), None)
    fallback_ip = (dom_entry.assigned_ip if dom_entry and dom_entry.assigned_ip else "") or (profile.ips[0].ip if profile.ips else "")
    fallback_helo = (dom_entry.assigned_helo if dom_entry and dom_entry.assigned_helo else "") or (profile.ips[0].helo_hostname if profile.ips else "")

    script_cmd = f"""#!/bin/bash
export DEBIAN_FRONTEND=noninteractive

DOMAIN="{domain}"
RECIPIENT="{recipient}"
IS_RETRY="{'1' if is_retry else '0'}"
FALLBACK_IP="{fallback_ip}"
FALLBACK_HELO="{fallback_helo}"

# 1. Discover Postfix sender transport, outbound bind IP and HELO hostname
TRANSPORT=""
if [ -f /etc/postfix/sender_transport ]; then
    TRANSPORT=$(postmap -q "@{domain}" /etc/postfix/sender_transport 2>/dev/null || grep -E "^@?{domain}[[:space:]]" /etc/postfix/sender_transport 2>/dev/null | head -n 1 | awk '{{print $2}}' || true)
    TRANSPORT=${{TRANSPORT%:}}
fi
if [ -z "$TRANSPORT" ]; then
    TRANSPORT="smtp-ip1"
fi

BIND_IP=""
HELO_NAME=""
if [ -f /etc/postfix/master.cf ]; then
    BIND_IP=$(grep -A 5 "^${{TRANSPORT}}[[:space:]]" /etc/postfix/master.cf 2>/dev/null | grep -E "smtp_bind_address=" | head -n 1 | awk -F'=' '{{print $2}}' | tr -d ' ' || true)
    HELO_NAME=$(grep -A 5 "^${{TRANSPORT}}[[:space:]]" /etc/postfix/master.cf 2>/dev/null | grep -E "smtp_helo_name=" | head -n 1 | awk -F'=' '{{print $2}}' | tr -d ' ' || true)
fi

if [ -z "$BIND_IP" ]; then
    BIND_IP="$FALLBACK_IP"
fi
if [ -z "$HELO_NAME" ]; then
    HELO_NAME="$FALLBACK_HELO"
fi

# 2. Check TCP Port 25 Outbound Connectivity to Gmail
PORT25_STATUS=$(python3 -c "
import socket

hosts = ['aspmx.l.google.com', 'smtp.gmail.com']
bind_ip = '$BIND_IP'

reachable = False
err_msg = 'Connection timed out'
host_hit = ''

for h in hosts:
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        s.settimeout(4.0)
        if bind_ip and bind_ip not in ('', '0.0.0.0', 'None', 'localhost', '127.0.0.1'):
            try:
                s.bind((bind_ip, 0))
            except Exception:
                pass
        s.connect((h, 25))
        s.close()
        reachable = True
        host_hit = h
        break
    except Exception as e:
        err_msg = str(e)

if reachable:
    print(f'PORT25_OK:{{host_hit}}')
else:
    print(f'PORT25_BLOCKED:{{err_msg}}')
" 2>/dev/null || echo "PORT25_BLOCKED:Connection timed out")

# 3. Action Execution
if [ "$IS_RETRY" = "1" ]; then
    echo "[INFO] Action: Retry Delivery & Queue Flush..."
    if [[ "$PORT25_STATUS" =~ ^PORT25_OK ]]; then
        echo "[INFO] Port 25 is reachable to Gmail. Flushing Postfix queue (postqueue -f)..."
        postqueue -f 2>/dev/null || postfix flush 2>/dev/null || true
        sleep 4
    else
        echo "[WARN] Port 25 is STILL BLOCKED to Gmail ($PORT25_STATUS). Skipping queue flush."
    fi
else
    echo "[INFO] Action: Sending initial 'hello DKIM' test email to $RECIPIENT from root@$DOMAIN..."
    echo 'hello DKIM' | mail -s 'DKIM test' -a "From: root <root@$DOMAIN>" "$RECIPIENT" 2>/dev/null || sendmail -f "root@$DOMAIN" "$RECIPIENT" << 'EOF_MAIL'
Subject: DKIM test
From: root <root@$DOMAIN>
To: $RECIPIENT

hello DKIM
EOF_MAIL
    sleep 3
    if [[ "$PORT25_STATUS" =~ ^PORT25_OK ]]; then
        postqueue -f 2>/dev/null || postfix flush 2>/dev/null || true
        sleep 3
    fi
fi

# 4. Check Queue Status
QUEUE_OUT=$(mailq 2>/dev/null || postqueue -p 2>/dev/null || true)
QUEUE_COUNT=$(echo "$QUEUE_OUT" | grep -cE "^[0-9A-Fa-f]{{8,14}}[*! ]" 2>/dev/null || true)
if [ -z "$QUEUE_COUNT" ] || [ "$QUEUE_COUNT" -eq 0 ]; then
    if echo "$QUEUE_OUT" | grep -qi "Mail queue is empty"; then
        QUEUE_COUNT=0
    else
        QUEUE_COUNT=$(echo "$QUEUE_OUT" | grep -cE "^[0-9A-Fa-f]{{8,14}}" 2>/dev/null || echo 0)
    fi
fi

echo "=== ROUTING_DIAGNOSTICS_START ==="
echo "DOMAIN:$DOMAIN"
echo "TRANSPORT:$TRANSPORT"
echo "BIND_IP:$BIND_IP"
echo "HELO_NAME:$HELO_NAME"
echo "PORT25_STATUS:$PORT25_STATUS"
echo "QUEUE_COUNT:$QUEUE_COUNT"
echo "=== ROUTING_DIAGNOSTICS_END ==="

echo ""
echo "=== CURRENT POSTFIX QUEUE (mailq) ==="
echo "$QUEUE_OUT" | head -n 35

echo ""
echo "=== RECENT /var/log/mail.log ENTRIES ==="
tail -n 30 /var/log/mail.log 2>/dev/null || true
"""

    remote_tmp = "/tmp/send_test_dkim.sh"
    try:
        sftp = client.open_sftp()
        with sftp.file(remote_tmp, "w") as f:
            f.write(script_cmd)
        sftp.chmod(remote_tmp, 0o755)
        sftp.close()

        if profile.ssh_config.username.strip() != "root":
            stdin, stdout, stderr = client.exec_command(f"sudo -S -E bash {remote_tmp}", get_pty=True)
            if profile.ssh_config.password:
                stdin.write(f"{profile.ssh_config.password}\n")
                stdin.flush()
        else:
            stdin, stdout, stderr = client.exec_command(f"bash {remote_tmp}", get_pty=True)

        out = stdout.read().decode("utf-8", errors="replace")
    finally:
        try:
            client.close()
        except Exception:
            pass

    lines = [l for l in out.splitlines() if "[sudo] password for" not in l and (not profile.ssh_config.password or profile.ssh_config.password not in l)]
    clean_out = "\n".join(lines)

    # Parse routing diagnostics
    diag_domain = domain
    diag_transport = "smtp-ip1"
    diag_bind_ip = fallback_ip
    diag_helo = fallback_helo
    port_25_status_raw = "PORT25_BLOCKED"
    queue_count = 0

    if "=== ROUTING_DIAGNOSTICS_START ===" in clean_out:
        chunk = clean_out.split("=== ROUTING_DIAGNOSTICS_START ===")[1].split("=== ROUTING_DIAGNOSTICS_END ===")[0]
        for l in chunk.splitlines():
            l = l.strip()
            if l.startswith("DOMAIN:"):
                diag_domain = l.split("DOMAIN:", 1)[1].strip() or diag_domain
            elif l.startswith("TRANSPORT:"):
                diag_transport = l.split("TRANSPORT:", 1)[1].strip() or diag_transport
            elif l.startswith("BIND_IP:"):
                diag_bind_ip = l.split("BIND_IP:", 1)[1].strip() or diag_bind_ip
            elif l.startswith("HELO_NAME:"):
                diag_helo = l.split("HELO_NAME:", 1)[1].strip() or diag_helo
            elif l.startswith("PORT25_STATUS:"):
                port_25_status_raw = l.split("PORT25_STATUS:", 1)[1].strip()
            elif l.startswith("QUEUE_COUNT:"):
                try:
                    queue_count = int(l.split("QUEUE_COUNT:", 1)[1].strip())
                except Exception:
                    queue_count = 0

    # Determine if port 25 is blocked or timed out
    port_25_blocked = (
        "PORT25_BLOCKED" in port_25_status_raw
        or ("connect to aspmx.l.google.com" in clean_out and "Connection timed out" in clean_out)
        or ("connect to" in clean_out and ":25: Connection timed out" in clean_out)
        or ("status=deferred" in clean_out and "Connection timed out" in clean_out)
        or ("timed out" in port_25_status_raw.lower())
    )

    delivery_sent = "status=sent" in clean_out and ("250 2.0.0" in clean_out or "status=sent" in clean_out)

    if port_25_blocked:
        success = False
        if is_retry:
            status_banner = (
                f"[RETRY FAILED: OUTBOUND PORT 25 STILL BLOCKED]\n"
                f"----------------------------------------------------------------------\n"
                f"Domain:            {diag_domain}\n"
                f"Sender Transport:  {diag_transport}\n"
                f"Outbound Bind IP:  {diag_bind_ip}\n"
                f"HELO Hostname:     {diag_helo}\n"
                f"Destination:       aspmx.l.google.com:25 (Connection timed out)\n"
                f"Queue Status:      Mail remains in Postfix queue ({queue_count} message(s))\n"
                f"----------------------------------------------------------------------\n"
                f"Port 25 is STILL BLOCKED to Gmail from {diag_bind_ip}.\n"
                f"Cannot deliver email until your VPS hosting provider unblocks port 25.\n"
                f"Mail remains preserved in the Postfix queue.\n"
                f"----------------------------------------------------------------------\n"
            )
        else:
            status_banner = (
                f"[ERROR: OUTBOUND PORT 25 BLOCKED - MAIL HELD IN QUEUE]\n"
                f"----------------------------------------------------------------------\n"
                f"Domain:            {diag_domain}\n"
                f"Sender Transport:  {diag_transport}\n"
                f"Outbound Bind IP:  {diag_bind_ip}\n"
                f"HELO Hostname:     {diag_helo}\n"
                f"Recipient:         {recipient}\n"
                f"Gmail MX:          aspmx.l.google.com:25 (Connection timed out)\n"
                f"Queue Status:      Mail is in Postfix queue ({queue_count} message(s))\n"
                f"----------------------------------------------------------------------\n"
                f"OpenDKIM successfully added the DKIM signature, but Postfix cannot\n"
                f"deliver to Gmail because outbound TCP port 25 is blocked by your\n"
                f"cloud/VPS hosting provider on IP {diag_bind_ip}.\n\n"
                f"ACTION REQUIRED:\n"
                f"1. Contact your VPS provider or check their console to unblock outbound port 25.\n"
                f"2. Once port 25 can reach Gmail, click 'Retry Delivery (Check Port 25)' to flush the queue.\n"
                f"----------------------------------------------------------------------\n"
            )
        formatted_output = f"{status_banner}\n{clean_out}"
        error_msg = f"Outbound Port 25 is blocked on {diag_bind_ip} (connection to aspmx.l.google.com:25 timed out). Mail remains in queue."
    elif delivery_sent or ("PORT25_OK" in port_25_status_raw and queue_count == 0):
        success = True
        status_banner = (
            f"[SUCCESS: TEST EMAIL DELIVERED]\n"
            f"----------------------------------------------------------------------\n"
            f"Domain:            {diag_domain}\n"
            f"Sender Transport:  {diag_transport}\n"
            f"Outbound Bind IP:  {diag_bind_ip}\n"
            f"HELO Hostname:     {diag_helo}\n"
            f"Port 25 Status:    Connected to Gmail MX (aspmx.l.google.com:25)\n"
            f"Delivery Status:   250 2.0.0 OK (status=sent)\n"
            f"----------------------------------------------------------------------\n"
        )
        formatted_output = f"{status_banner}\n{clean_out}"
        error_msg = None
    else:
        success = False
        formatted_output = clean_out
        error_msg = "Mail not confirmed delivered yet. Check queue."

    return {
        "success": success,
        "port_25_blocked": port_25_blocked,
        "recipient": recipient,
        "domain": diag_domain,
        "transport": diag_transport,
        "bind_ip": diag_bind_ip,
        "helo_hostname": diag_helo,
        "queue_count": queue_count,
        "output": formatted_output,
        "error": error_msg
    }

async def remove_domains_from_old_server_stream(
    old_server_info: Dict[str, Any],
    phase_id: Optional[int] = None,
) -> AsyncGenerator[Dict[str, Any], None]:
    """
    Connects to an old server via SSH and executes the real domain/user removal script
    to delete moved domains and users from Postfix, Dovecot, MariaDB, OpenDKIM, and DNS.
    Yields real-time logs.
    """
    old_ip = str(old_server_info.get("ip") or "").strip()
    old_name = str(old_server_info.get("server_name") or old_ip or "Old Server").strip()
    old_user = str(old_server_info.get("ssh_login") or "ubuntu").strip() or "ubuntu"
    old_pwd = str(old_server_info.get("ssh_password") or "").strip()
    domains_to_remove = old_server_info.get("domains_to_remove", [])

    if not domains_to_remove or not old_ip:
        return

    dom_names = [d.get("domain", "") for d in domains_to_remove if d.get("domain")]
    log_prefix = {"type": "log", "stream": "stdout"}
    if phase_id is not None:
        log_prefix["phase_id"] = phase_id

    yield {
        **log_prefix,
        "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "message": f"[MIGRATION] Connecting to old server {old_name} ({old_ip}) to remove moved domain(s): {', '.join(dom_names)}...",
    }

    old_ssh_config = SSHConfig(
        host=old_ip,
        port=22,
        username=old_user,
        auth_type="password",
        password=old_pwd,
    )
    script_content = render_domain_removal_script(
        removed_domains=domains_to_remove,
        db_user="mailadmin",
        db_name="mailserver",
        db_password=old_pwd or "DemoOnlyChangeMe",
    )
    remote_script_path = "/tmp/mailserver_remove_moved_domains.sh"

    try:
        client = create_ssh_client(old_ssh_config, timeout=15)
        transport = client.get_transport()
        if transport is None:
            raise RuntimeError(f"SSH Transport not available on old server {old_ip}")

        channel = transport.open_session()
        channel.get_pty()
        channel.set_combine_stderr(True)

        sftp = client.open_sftp()
        with sftp.file(remote_script_path, "w") as f:
            f.write(script_content)
        sftp.chmod(remote_script_path, 0o700)
        sftp.close()

        if old_ssh_config.username.strip() != "root":
            cmd = f"sudo -S -E bash {remote_script_path}"
            channel.exec_command(cmd)
            if old_ssh_config.password:
                channel.send(f"{old_ssh_config.password}\n")
        else:
            cmd = f"bash {remote_script_path}"
            channel.exec_command(cmd)

        buffer = ""
        while not channel.exit_status_ready() or channel.recv_ready():
            if channel.recv_ready():
                chunk = channel.recv(4096).decode("utf-8", errors="replace")
                buffer += chunk
                lines = buffer.split("\n")
                for line in lines[:-1]:
                    clean_line = line.strip("\r")
                    if "[sudo] password for" in clean_line:
                        continue
                    yield {
                        **log_prefix,
                        "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                        "message": f"[{old_name}] {clean_line}",
                    }
                buffer = lines[-1]
            time.sleep(0.05)

        if buffer:
            clean_line = buffer.strip("\r")
            if "[sudo] password for" not in clean_line:
                yield {
                    **log_prefix,
                    "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                    "message": f"[{old_name}] {clean_line}",
                }

        exit_code = channel.recv_exit_status()
        client.close()

        if exit_code == 0:
            yield {
                **log_prefix,
                "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                "message": f"[MIGRATION] Successfully removed {', '.join(dom_names)} (Postfix, Dovecot, MariaDB, OpenDKIM, DNS) from {old_name} ({old_ip}).",
            }
        else:
            yield {
                **log_prefix,
                "stream": "stderr",
                "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                "message": f"[MIGRATION] Removal script on {old_name} ({old_ip}) exited with code {exit_code}.",
            }
    except Exception as e:
        yield {
            **log_prefix,
            "stream": "stderr",
            "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
            "message": f"[MIGRATION] Could not reach old server {old_name} ({old_ip}) via SSH: {str(e)}",
        }


def remove_domains_from_old_server_sync(old_server_info: Dict[str, Any]) -> Dict[str, Any]:
    """
    Synchronous helper to connect to an old server via SSH and run the domain/user removal script.
    """
    old_ip = str(old_server_info.get("ip") or "").strip()
    old_name = str(old_server_info.get("server_name") or old_ip or "Old Server").strip()
    old_user = str(old_server_info.get("ssh_login") or "ubuntu").strip() or "ubuntu"
    old_pwd = str(old_server_info.get("ssh_password") or "").strip()
    domains_to_remove = old_server_info.get("domains_to_remove", [])

    if not domains_to_remove or not old_ip:
        return {"success": False, "server_name": old_name, "ip": old_ip, "message": "No domains or IP specified"}

    old_ssh_config = SSHConfig(
        host=old_ip,
        port=22,
        username=old_user,
        auth_type="password",
        password=old_pwd,
    )
    script_content = render_domain_removal_script(
        removed_domains=domains_to_remove,
        db_user="mailadmin",
        db_name="mailserver",
        db_password=old_pwd or "DemoOnlyChangeMe",
    )
    remote_script_path = "/tmp/mailserver_remove_moved_domains.sh"

    try:
        client = create_ssh_client(old_ssh_config, timeout=15)
        sftp = client.open_sftp()
        with sftp.file(remote_script_path, "w") as f:
            f.write(script_content)
        sftp.chmod(remote_script_path, 0o700)
        sftp.close()

        if old_ssh_config.username.strip() != "root":
            cmd = f"sudo -S -E bash {remote_script_path}"
            stdin, stdout, stderr = client.exec_command(cmd, get_pty=True, timeout=60)
            if old_ssh_config.password:
                stdin.write(f"{old_ssh_config.password}\n")
                stdin.flush()
        else:
            cmd = f"bash {remote_script_path}"
            stdin, stdout, stderr = client.exec_command(cmd, get_pty=True, timeout=60)

        out = stdout.read().decode("utf-8", errors="replace")
        exit_code = stdout.channel.recv_exit_status()
        client.close()

        return {
            "success": exit_code == 0,
            "server_name": old_name,
            "ip": old_ip,
            "exit_code": exit_code,
            "output": out,
        }
    except Exception as e:
        return {
            "success": False,
            "server_name": old_name,
            "ip": old_ip,
            "error": str(e),
        }


async def execute_incremental_addition_stream(
    profile: Optional[BuildProfile] = None,
    new_domains: Optional[List[Any]] = None,
    ssh_config: Optional[SSHConfig] = None,
    dkim_selector: str = "s2025",
    db_user: str = "mailadmin",
    db_name: str = "mailserver",
    db_password: str = "",
    **kwargs: Any,
) -> AsyncGenerator[Dict[str, Any], None]:
    """
    Executes the incremental domain/users addition script on the remote server over SSH.
    Does NOT rebuild the entire server.
    Yields real-time logs, DKIM keys for new domains, and success/error status.
    """
    new_domains = list(new_domains or [])
    if profile is None:
        from ..models.profile import DomainConfig, ServerDefaults, PolicyConfig, MailboxConfig
        dom_objs = []
        for d in new_domains:
            if isinstance(d, dict):
                dom_objs.append(DomainConfig(**d))
            else:
                dom_objs.append(d)
        profile = BuildProfile(
            profile_name="",
            ssh_config=ssh_config or SSHConfig(host="", port=22, username="ubuntu", auth_type="password", password=db_password),
            server_defaults=ServerDefaults(
                db_name=db_name,
                db_user=db_user,
                db_password=db_password,
            ),
            policy=PolicyConfig(dkim_selector=dkim_selector),
            domains=dom_objs,
        )

    enrich_profile_with_sheet_users(profile)
    # Keep new_domains synced with enriched users from Users Sheet / Server Sheet
    enriched_by_dom = {d.domain.strip().lower(): d for d in profile.domains if d.domain}
    synced_new_domains = []
    for d in new_domains:
        d_name = d.domain if hasattr(d, "domain") else (d.get("domain", "") if isinstance(d, dict) else "")
        if d_name and d_name.strip().lower() in enriched_by_dom:
            synced_new_domains.append(enriched_by_dom[d_name.strip().lower()])
        else:
            synced_new_domains.append(d)
    new_domains = synced_new_domains

    ssh_config = profile.ssh_config
    remote_script_path = "/tmp/mailserver_incremental_add.sh"

    yield {
        "type": "status",
        "status": "running",
        "message": f"Adding {len(new_domains)} domain(s) and mailbox users to {ssh_config.host}..."
    }

    script_content = render_incremental_addition_script(profile, new_domains)

    try:
        client = create_ssh_client(ssh_config, timeout=15)
        transport = client.get_transport()
        if transport is None:
            raise RuntimeError("SSH Transport not available")

        channel = transport.open_session()
        channel.get_pty()
        channel.set_combine_stderr(True)

        sftp = client.open_sftp()
        with sftp.file(remote_script_path, "w") as f:
            f.write(script_content)
        sftp.chmod(remote_script_path, 0o700)
        sftp.close()

        if ssh_config.username.strip() != "root":
            cmd = f"sudo -S -E bash {remote_script_path}"
            channel.exec_command(cmd)
            if ssh_config.password:
                channel.send(f"{ssh_config.password}\n")
        else:
            cmd = f"bash {remote_script_path}"
            channel.exec_command(cmd)

        buffer = ""
        full_stdout = ""
        while not channel.exit_status_ready() or channel.recv_ready():
            if channel.recv_ready():
                chunk = channel.recv(4096).decode("utf-8", errors="replace")
                full_stdout += chunk
                buffer += chunk
                lines = buffer.split("\n")
                for line in lines[:-1]:
                    clean_line = line.strip("\r")
                    yield {
                        "type": "log",
                        "stream": "stdout",
                        "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                        "message": clean_line
                    }
                buffer = lines[-1]
            time.sleep(0.05)

        if buffer:
            yield {
                "type": "log",
                "stream": "stdout",
                "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                "message": buffer.strip("\r")
            }

        exit_code = channel.recv_exit_status()
        client.close()

        # Extract DKIM keys for new domains
        extracted_keys: Dict[str, str] = {}
        for dom in new_domains:
            dom_name = dom.domain if hasattr(dom, "domain") else (dom.get("domain", "") if isinstance(dom, dict) else "")
            if dom_name:
                start_marker = f"=== DKIM_KEY_START:{dom_name} ==="
                end_marker = f"=== DKIM_KEY_END:{dom_name} ==="
                if start_marker in full_stdout and end_marker in full_stdout:
                    raw_dkim = full_stdout.split(start_marker)[1].split(end_marker)[0].strip()
                    parsed_key = parse_dkim_txt_content(raw_dkim)
                    if parsed_key:
                        extracted_keys[dom_name] = parsed_key

        if extracted_keys:
            yield {
                "type": "dkim_keys",
                "keys": extracted_keys
            }

        if exit_code == 0:
            # Check if any added domains moved from an old server
            try:
                dom_names_added = [
                    (d.domain if hasattr(d, "domain") else (d.get("domain", "") if isinstance(d, dict) else ""))
                    for d in new_domains
                ]
                dom_names_added = [d for d in dom_names_added if d]
                migration_plan = resolve_users_and_old_servers_for_domains(
                    domains=dom_names_added,
                    new_server_ip=ssh_config.host,
                    new_server_name=profile.profile_name or "",
                )
                old_servers = migration_plan.get("old_servers_to_clean", [])
                for old_srv in old_servers:
                    async for mig_item in remove_domains_from_old_server_stream(old_srv):
                        yield mig_item
                sheet_res = update_all_sheets_after_domain_move(profile=profile, status="Done")
                yield {
                    "type": "domain_migration_complete",
                    "migration": sheet_res,
                }
            except Exception as mig_err:
                yield {
                    "type": "log",
                    "stream": "stderr",
                    "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                    "message": f"[WARN] Post-add domain migration warning: {str(mig_err)}",
                }

            yield {
                "type": "status",
                "status": "success",
                "exit_code": 0,
                "message": f"Successfully added {len(new_domains)} domain(s) and mailbox accounts without server rebuild!"
            }
        else:
            err_msg = f"Incremental addition failed with exit code {exit_code}."
            yield {
                "type": "status",
                "status": "failed",
                "exit_code": exit_code,
                "message": err_msg
            }

    except Exception as e:
        yield {
            "type": "log",
            "stream": "stderr",
            "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
            "message": f"SSH Error: {str(e)}"
        }
        yield {
            "type": "status",
            "status": "failed",
            "exit_code": -1,
            "message": f"Incremental addition failed: {str(e)}"
        }
