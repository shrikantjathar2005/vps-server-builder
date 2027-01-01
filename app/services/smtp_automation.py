"""
SMTP Automation service for creating virtual email accounts on provisioned
Postfix + Dovecot + MariaDB SMTP servers over SSH.

Logic adapted directly from Automate user Create for SMTP Server/create_email_account.py.
"""

import base64
import re
import secrets
import string
import uuid
from typing import Dict, List, Optional, Tuple

import openpyxl
import paramiko

LOCAL_PART_RE = re.compile(r"^[a-z0-9](?:[a-z0-9._+-]*[a-z0-9])?$")
DOMAIN_RE = re.compile(
    r"^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$"
)
PASSWORD_SYMBOLS = "!@#$%^&*-_+="

REMOTE_SCRIPT_TEMPLATE = r"""#!/usr/bin/env bash
set -euo pipefail

PAYLOAD_FILE="__PAYLOAD_FILE__"
SCRIPT_FILE="__SCRIPT_FILE__"
SQL_FILE=""
CNF_FILE=""

cleanup() {
    rm -f "$PAYLOAD_FILE" "$SCRIPT_FILE" || true
    if [ -n "$SQL_FILE" ]; then
        rm -f "$SQL_FILE" || true
    fi
    if [ -n "$CNF_FILE" ]; then
        rm -f "$CNF_FILE" || true
    fi
}
trap cleanup EXIT

if [ ! -f "$PAYLOAD_FILE" ]; then
    echo "Error: missing payload file on remote host." >&2
    exit 1
fi

mapfile -t LINES < "$PAYLOAD_FILE"
rm -f "$PAYLOAD_FILE"

if [ "${#LINES[@]}" -lt 4 ]; then
    echo "Error: incomplete payload data." >&2
    exit 1
fi

LOCAL_PART="$(printf '%s' "${LINES[0]}" | base64 -d)"
DOMAIN="$(printf '%s' "${LINES[1]}" | base64 -d)"
EMAIL="$(printf '%s' "${LINES[2]}" | base64 -d)"
PLAIN_PASS="$(printf '%s' "${LINES[3]}" | base64 -d)"

# Locate MariaDB / MySQL client
if command -v mariadb >/dev/null 2>&1; then
    DB_BIN="mariadb"
elif command -v mysql >/dev/null 2>&1; then
    DB_BIN="mysql"
else
    echo "Error: neither mariadb nor mysql client is installed on the server." >&2
    exit 1
fi

# Discover DB connection details and password scheme from server configs
DB_NAME=""
DB_USER=""
DB_PASS=""
DB_HOST="127.0.0.1"
PASS_SCHEME="PLAIN"

if [ -r /etc/postfix/sql/virtual_mailboxes.cf ]; then
    DB_NAME="$(awk -F= '/^[[:space:]]*dbname[[:space:]]*=/{sub(/^[[:space:]]+|[[:space:]]+$/, "", $2); print $2; exit}' /etc/postfix/sql/virtual_mailboxes.cf | tr -d '\r')"
    DB_USER="$(awk -F= '/^[[:space:]]*user[[:space:]]*=/{sub(/^[[:space:]]+|[[:space:]]+$/, "", $2); print $2; exit}' /etc/postfix/sql/virtual_mailboxes.cf | tr -d '\r')"
    DB_HOST="$(awk -F= '/^[[:space:]]*hosts[[:space:]]*=/{sub(/^[[:space:]]+|[[:space:]]+$/, "", $2); print $2; exit}' /etc/postfix/sql/virtual_mailboxes.cf | tr -d '\r')"
    DB_PASS="$(sed -n 's/^[[:space:]]*password[[:space:]]*=[[:space:]]*//p' /etc/postfix/sql/virtual_mailboxes.cf | head -n 1 | tr -d '\r')"
fi

if [ -r /etc/dovecot/dovecot-sql.conf.ext ]; then
    PARSED_SCHEME="$(awk -F= '/^[[:space:]]*default_pass_scheme[[:space:]]*=/{sub(/^[[:space:]]+|[[:space:]]+$/, "", $2); print toupper($2); exit}' /etc/dovecot/dovecot-sql.conf.ext | tr -d '\r')"
    if [ -n "$PARSED_SCHEME" ]; then
        PASS_SCHEME="$PARSED_SCHEME"
    fi

    CONNECT_LINE="$(sed -n 's/^[[:space:]]*connect[[:space:]]*=[[:space:]]*//p' /etc/dovecot/dovecot-sql.conf.ext | head -n 1 | tr -d '\r')"
    if [ -n "$CONNECT_LINE" ]; then
        if [ -z "$DB_NAME" ]; then
            DB_NAME="$(printf '%s\n' "$CONNECT_LINE" | sed -n 's/.*dbname=\([^[:space:]]*\).*/\1/p')"
        fi
        if [ -z "$DB_USER" ]; then
            DB_USER="$(printf '%s\n' "$CONNECT_LINE" | sed -n 's/.*user=\([^[:space:]]*\).*/\1/p')"
        fi
        if [ -z "$DB_HOST" ]; then
            DB_HOST="$(printf '%s\n' "$CONNECT_LINE" | sed -n 's/.*host=\([^[:space:]]*\).*/\1/p')"
        fi
        if [ -z "$DB_PASS" ]; then
            DB_PASS="$(printf '%s\n' "$CONNECT_LINE" | sed -n 's/.*password=//p')"
        fi
    fi
fi

if [ -z "$DB_NAME" ]; then
    DB_NAME="mailserver"
fi
if [ -z "$DB_HOST" ]; then
    DB_HOST="127.0.0.1"
fi

# Validate DB identifier to avoid SQL injection via backticks
if ! [[ "$DB_NAME" =~ ^[A-Za-z0-9_]+$ ]]; then
    echo "Error: invalid database name discovered in server configuration." >&2
    exit 1
fi

cnf_escape() {
    printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'
}

sql_escape() {
    printf '%s' "$1" | sed "s/\\\\/\\\\\\\\/g; s/'/''/g"
}

SQL_FILE="$(mktemp /tmp/mail_sql_XXXXXX.sql)"
chmod 600 "$SQL_FILE"

USE_SOCKET_AUTH=1
if ! "$DB_BIN" --batch --raw --skip-column-names -e "SELECT 1;" >/dev/null 2>&1; then
    USE_SOCKET_AUTH=0
    if [ -z "$DB_USER" ] || [ -z "$DB_PASS" ]; then
        echo "Error: could not authenticate to MariaDB/MySQL via root socket or server config files." >&2
        exit 1
    fi
    CNF_FILE="$(mktemp /tmp/mail_cnf_XXXXXX.cnf)"
    chmod 600 "$CNF_FILE"
    {
        printf '[client]\n'
        printf 'host="%s"\n' "$(cnf_escape "$DB_HOST")"
        printf 'user="%s"\n' "$(cnf_escape "$DB_USER")"
        printf 'password="%s"\n' "$(cnf_escape "$DB_PASS")"
    } > "$CNF_FILE"
fi

run_sql() {
    if [ "$USE_SOCKET_AUTH" -eq 1 ]; then
        "$DB_BIN" --batch --raw --skip-column-names < "$SQL_FILE"
    else
        "$DB_BIN" --defaults-extra-file="$CNF_FILE" --batch --raw --skip-column-names < "$SQL_FILE"
    fi
}

ESC_DOMAIN="$(sql_escape "$DOMAIN")"
ESC_EMAIL="$(sql_escape "$EMAIL")"

# 1. Verify domain is already configured in the database
printf "SELECT \`name\` FROM \`%s\`.\`domains\` WHERE \`name\` = '%s' LIMIT 1;\n" "$DB_NAME" "$ESC_DOMAIN" > "$SQL_FILE"
FOUND_DOMAIN="$(run_sql)"
if [ "$FOUND_DOMAIN" != "$DOMAIN" ]; then
    echo "Error: domain '$DOMAIN' is not configured in database '$DB_NAME'." >&2
    exit 1
fi

# 2. Prevent overwriting an existing email account
printf "SELECT \`email\` FROM \`%s\`.\`users\` WHERE \`email\` = '%s' LIMIT 1;\n" "$DB_NAME" "$ESC_EMAIL" > "$SQL_FILE"
EXISTING_EMAIL="$(run_sql)"
if [ -n "$EXISTING_EMAIL" ]; then
    echo "Error: email account '$EMAIL' already exists." >&2
    exit 1
fi

# 3. Format password according to Dovecot's configured default_pass_scheme
if [ "$PASS_SCHEME" = "PLAIN" ]; then
    STORED_PASS="$PLAIN_PASS"
else
    if ! command -v doveadm >/dev/null 2>&1; then
        echo "Error: server uses password scheme '$PASS_SCHEME' but doveadm is not installed." >&2
        exit 1
    fi
    STORED_PASS="$(doveadm pw -s "$PASS_SCHEME" -p "$PLAIN_PASS")"
fi

ESC_STORED_PASS="$(sql_escape "$STORED_PASS")"

# 4. Insert the new virtual mailbox user
printf "INSERT INTO \`%s\`.\`users\` (\`email\`, \`domain\`, \`password\`, \`quota_mb\`, \`active\`) VALUES ('%s', '%s', '%s', 0, 1);\n" \
    "$DB_NAME" "$ESC_EMAIL" "$ESC_DOMAIN" "$ESC_STORED_PASS" > "$SQL_FILE"
run_sql >/dev/null

# 5. Pre-create Maildir directory if /var/vmail exists
if [ -d /var/vmail ]; then
    VMAIL_UID="$(id -u vmail 2>/dev/null || echo 150)"
    VMAIL_GID="$(id -g vmail 2>/dev/null || echo 150)"
    mkdir -p "/var/vmail/$DOMAIN/$LOCAL_PART"
    chown "$VMAIL_UID:$VMAIL_GID" "/var/vmail/$DOMAIN" "/var/vmail/$DOMAIN/$LOCAL_PART"
    chmod 750 "/var/vmail/$DOMAIN" "/var/vmail/$DOMAIN/$LOCAL_PART"
fi

# 6. Verify Postfix SQL virtual mailbox map lookup (if configured)
if command -v postmap >/dev/null 2>&1 && [ -r /etc/postfix/sql/virtual_mailboxes.cf ]; then
    MAP_RESULT="$(postmap -q "$EMAIL" mysql:/etc/postfix/sql/virtual_mailboxes.cf || true)"
    if [ "$MAP_RESULT" != "$EMAIL" ]; then
        echo "Error: account inserted, but Postfix virtual mailbox lookup verification failed for '$EMAIL'." >&2
        exit 1
    fi
fi
"""


def generate_strong_password(length: int = 16) -> str:
    """Generate a strong random password with uppercase, lowercase, digits, and symbols."""
    if length < 12:
        raise ValueError("Password length must be at least 12 characters.")
    rng = secrets.SystemRandom()
    chars = [
        secrets.choice(string.ascii_uppercase),
        secrets.choice(string.ascii_uppercase),
        secrets.choice(string.ascii_lowercase),
        secrets.choice(string.ascii_lowercase),
        secrets.choice(string.digits),
        secrets.choice(string.digits),
        secrets.choice(PASSWORD_SYMBOLS),
        secrets.choice(PASSWORD_SYMBOLS),
    ]
    alphabet = string.ascii_letters + string.digits + PASSWORD_SYMBOLS
    chars.extend(secrets.choice(alphabet) for _ in range(length - len(chars)))
    rng.shuffle(chars)
    return "".join(chars)


def validate_inputs(local_part: str, domain: str) -> Tuple[str, str, str]:
    """Validate and normalize email local part and domain."""
    clean_local = local_part.strip().lower()
    clean_domain = domain.strip().lower()

    if not clean_local or len(clean_local) > 64 or ".." in clean_local or not LOCAL_PART_RE.match(clean_local):
        raise ValueError(
            "Invalid email local part. Provide only the name before '@' (letters, digits, '.', '_', '+', '-')."
        )
    if not clean_domain or len(clean_domain) > 253 or ".." in clean_domain or not DOMAIN_RE.match(clean_domain):
        raise ValueError("Invalid domain name.")

    return clean_local, clean_domain, f"{clean_local}@{clean_domain}"


def create_email_account(
    server_ip: str,
    username: str,
    password: str,
    domain: str,
    local_part: str,
    ssh_port: int = 22,
    password_length: int = 16,
) -> Tuple[str, str]:
    """Connect over SSH to create one virtual email account and return (email, generated_password)."""
    clean_local, clean_domain, email = validate_inputs(local_part, domain)
    generated_password = generate_strong_password(password_length)

    token = uuid.uuid4().hex
    remote_payload = f"/tmp/.mail_add_payload_{token}"
    remote_script = f"/tmp/.mail_add_script_{token}.sh"

    payload_text = "\n".join(
        base64.b64encode(value.encode("utf-8")).decode("ascii")
        for value in (clean_local, clean_domain, email, generated_password)
    ) + "\n"
    script_text = (
        REMOTE_SCRIPT_TEMPLATE
        .replace("__PAYLOAD_FILE__", remote_payload)
        .replace("__SCRIPT_FILE__", remote_script)
        .replace("\r\n", "\n")
    )

    client = paramiko.SSHClient()
    client.set_missing_host_key_policy(paramiko.AutoAddPolicy())

    try:
        client.connect(
            hostname=server_ip.strip(),
            port=ssh_port,
            username=username.strip(),
            password=password,
            timeout=15,
            banner_timeout=15,
            auth_timeout=15,
        )

        sftp = client.open_sftp()
        try:
            with sftp.file(remote_payload, "w") as pf:
                pf.write(payload_text)
            sftp.chmod(remote_payload, 0o600)

            with sftp.file(remote_script, "w") as sf:
                sf.write(script_text)
            sftp.chmod(remote_script, 0o700)
        finally:
            sftp.close()

        if username.strip() == "root":
            cmd = f"bash {remote_script}"
            stdin, stdout, stderr = client.exec_command(cmd, timeout=60)
            stdin.channel.shutdown_write()
        else:
            cmd = f"sudo -S -p '' bash {remote_script}"
            stdin, stdout, stderr = client.exec_command(cmd, timeout=60)
            stdin.write(f"{password}\n")
            stdin.flush()
            stdin.channel.shutdown_write()

        err_output = stderr.read().decode("utf-8", errors="replace").strip()
        stdout.read()
        exit_code = stdout.channel.recv_exit_status()

        if exit_code != 0:
            raise RuntimeError(err_output or f"Remote account creation failed with exit code {exit_code}.")

        return email, generated_password
    finally:
        try:
            sftp = client.open_sftp()
            for path in (remote_payload, remote_script):
                try:
                    sftp.remove(path)
                except OSError:
                    pass
            sftp.close()
        except Exception:
            pass
        client.close()


def create_email_accounts_batch(
    server_ip: str,
    username: str,
    password: str,
    domain: str,
    names: List[str],
    ssh_port: int = 22,
    password_length: int = 16,
    auto_provision_domain: bool = True,
    dkim_selector: str = "s2025",
    server_name: str = "",
    provider: str = "",
    sync_sheets: bool = True,
) -> dict:
    """Create multiple virtual email accounts for a domain on the target SMTP server and sync all sheets."""
    clean_names = [n.strip() for n in names if n and n.strip()]
    if not all((server_ip.strip(), username.strip(), password, domain.strip())) or not clean_names:
        raise ValueError("Server IP, SSH username, SSH password, domain, and at least one name are required.")

    clean_domain = domain.strip().lower()
    domain_provisioned = False
    domain_was_added = False

    if auto_provision_domain:
        prov_res = provision_domain_on_server(
            server_ip=server_ip,
            username=username,
            password=password,
            domain=clean_domain,
            ssh_port=ssh_port,
            dkim_selector=dkim_selector,
        )
        domain_provisioned = True
        domain_was_added = bool(prov_res.get("added"))

    results = []
    success_count = 0
    error_count = 0

    for local_part in clean_names:
        try:
            email, generated_password = create_email_account(
                server_ip=server_ip,
                username=username,
                password=password,
                domain=clean_domain,
                local_part=local_part,
                ssh_port=ssh_port,
                password_length=password_length,
            )

            if sync_sheets:
                _sync_created_user_to_all_sheets(
                    email=email,
                    password=generated_password,
                    local_part=local_part,
                    domain=clean_domain,
                    server_ip=server_ip.strip(),
                    server_name=server_name.strip(),
                    provider=provider.strip(),
                )

            results.append({
                "name": local_part,
                "success": True,
                "email": email,
                "password": generated_password,
                "error": None,
            })
            success_count += 1
        except Exception as exc:
            results.append({
                "name": local_part,
                "success": False,
                "email": None,
                "password": None,
                "error": str(exc),
            })
            error_count += 1

    if sync_sheets and (domain_was_added or success_count > 0):
        ensure_domain_in_sheets(
            domain=clean_domain,
            server_name=server_name.strip(),
            provider=provider.strip(),
            server_ip=server_ip.strip(),
        )

    return {
        "server_ip": server_ip.strip(),
        "domain": clean_domain,
        "domain_provisioned": domain_provisioned,
        "domain_was_added": domain_was_added,
        "synced_sheets": bool(sync_sheets),
        "success_count": success_count,
        "error_count": error_count,
        "results": results,
    }


PROVISION_DOMAIN_SCRIPT_TEMPLATE = r"""#!/usr/bin/env bash
set -euo pipefail

DOMAIN="__DOMAIN__"
SELECTOR="__SELECTOR__"
SERVER_IP="__SERVER_IP__"
SQL_FILE=""
CNF_FILE=""

cleanup() {
    if [ -n "$SQL_FILE" ]; then rm -f "$SQL_FILE" || true; fi
    if [ -n "$CNF_FILE" ]; then rm -f "$CNF_FILE" || true; fi
}
trap cleanup EXIT

if command -v mariadb >/dev/null 2>&1; then
    DB_BIN="mariadb"
elif command -v mysql >/dev/null 2>&1; then
    DB_BIN="mysql"
else
    echo "Error: neither mariadb nor mysql client is installed on the server." >&2
    exit 1
fi

DB_NAME="mailserver"
DB_USER=""
DB_PASS=""
DB_HOST="127.0.0.1"

if [ -r /etc/postfix/sql/virtual_mailboxes.cf ]; then
    DB_NAME="$(awk -F= '/^[[:space:]]*dbname[[:space:]]*=/{sub(/^[[:space:]]+|[[:space:]]+$/, "", $2); print $2; exit}' /etc/postfix/sql/virtual_mailboxes.cf | tr -d '\r')"
    DB_USER="$(awk -F= '/^[[:space:]]*user[[:space:]]*=/{sub(/^[[:space:]]+|[[:space:]]+$/, "", $2); print $2; exit}' /etc/postfix/sql/virtual_mailboxes.cf | tr -d '\r')"
    DB_HOST="$(awk -F= '/^[[:space:]]*hosts[[:space:]]*=/{sub(/^[[:space:]]+|[[:space:]]+$/, "", $2); print $2; exit}' /etc/postfix/sql/virtual_mailboxes.cf | tr -d '\r')"
    DB_PASS="$(sed -n 's/^[[:space:]]*password[[:space:]]*=[[:space:]]*//p' /etc/postfix/sql/virtual_mailboxes.cf | head -n 1 | tr -d '\r')"
fi

[ -z "$DB_NAME" ] && DB_NAME="mailserver"
[ -z "$DB_HOST" ] && DB_HOST="127.0.0.1"

if ! [[ "$DB_NAME" =~ ^[A-Za-z0-9_]+$ ]]; then
    echo "Error: invalid database name discovered in server configuration." >&2
    exit 1
fi

cnf_escape() { printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'; }
sql_escape() { printf '%s' "$1" | sed "s/\\\\/\\\\\\\\/g; s/'/''/g"; }

SQL_FILE="$(mktemp /tmp/mail_dom_sql_XXXXXX.sql)"
chmod 600 "$SQL_FILE"

USE_SOCKET_AUTH=1
if ! "$DB_BIN" --batch --raw --skip-column-names -e "SELECT 1;" >/dev/null 2>&1; then
    USE_SOCKET_AUTH=0
    if [ -z "$DB_USER" ] || [ -z "$DB_PASS" ]; then
        echo "Error: could not authenticate to MariaDB/MySQL." >&2
        exit 1
    fi
    CNF_FILE="$(mktemp /tmp/mail_dom_cnf_XXXXXX.cnf)"
    chmod 600 "$CNF_FILE"
    {
        printf '[client]\n'
        printf 'host="%s"\n' "$(cnf_escape "$DB_HOST")"
        printf 'user="%s"\n' "$(cnf_escape "$DB_USER")"
        printf 'password="%s"\n' "$(cnf_escape "$DB_PASS")"
    } > "$CNF_FILE"
fi

run_sql() {
    if [ "$USE_SOCKET_AUTH" -eq 1 ]; then
        "$DB_BIN" --batch --raw --skip-column-names < "$SQL_FILE"
    else
        "$DB_BIN" --defaults-extra-file="$CNF_FILE" --batch --raw --skip-column-names < "$SQL_FILE"
    fi
}

ESC_DOMAIN="$(sql_escape "$DOMAIN")"
printf "SELECT \`name\` FROM \`%s\`.\`domains\` WHERE \`name\` = '%s' LIMIT 1;\n" "$DB_NAME" "$ESC_DOMAIN" > "$SQL_FILE"
EXISTING_DOM="$(run_sql)"

if [ "$EXISTING_DOM" = "$DOMAIN" ]; then
    echo "DOMAIN_ALREADY_EXISTS"
    exit 0
fi

# 1. Insert domain into MariaDB
printf "INSERT IGNORE INTO \`%s\`.\`domains\` (\`name\`) VALUES ('%s');\n" "$DB_NAME" "$ESC_DOMAIN" > "$SQL_FILE"
run_sql >/dev/null

# 2. Configure OpenDKIM key & tables if OpenDKIM is present
if [ -d /etc/opendkim ]; then
    mkdir -p "/etc/opendkim/keys/$DOMAIN"
    if [ ! -s "/etc/opendkim/keys/$DOMAIN/${SELECTOR}.private" ]; then
        if command -v opendkim-genkey >/dev/null 2>&1; then
            opendkim-genkey -b 2048 -s "$SELECTOR" -d "$DOMAIN" -D "/etc/opendkim/keys/$DOMAIN" 2>/dev/null || true
        fi
        if [ ! -s "/etc/opendkim/keys/$DOMAIN/${SELECTOR}.private" ] && command -v openssl >/dev/null 2>&1; then
            openssl genrsa -out "/etc/opendkim/keys/$DOMAIN/${SELECTOR}.private" 2048 2>/dev/null
            PUBKEY="$(openssl rsa -in "/etc/opendkim/keys/$DOMAIN/${SELECTOR}.private" -pubout -outform PEM 2>/dev/null | grep -v -- '^-' | tr -d '\r\n[:space:]')"
            printf "%s._domainkey\tIN\tTXT\t( \"v=DKIM1; k=rsa; \"\n\t  \"p=%s\" )  ; ----- DKIM key %s for %s\n" "$SELECTOR" "$PUBKEY" "$SELECTOR" "$DOMAIN" > "/etc/opendkim/keys/$DOMAIN/${SELECTOR}.txt"
        fi
    fi
    chown -R opendkim:opendkim "/etc/opendkim/keys/$DOMAIN" 2>/dev/null || true
    chmod 0600 "/etc/opendkim/keys/$DOMAIN/${SELECTOR}.private" 2>/dev/null || true
    chmod 0644 "/etc/opendkim/keys/$DOMAIN/${SELECTOR}.txt" 2>/dev/null || true

    if [ -f /etc/opendkim/KeyTable ] && ! grep -qF "${SELECTOR}._domainkey.${DOMAIN}" /etc/opendkim/KeyTable; then
        echo "${SELECTOR}._domainkey.${DOMAIN} ${DOMAIN}:${SELECTOR}:/etc/opendkim/keys/${DOMAIN}/${SELECTOR}.private" >> /etc/opendkim/KeyTable
    fi
    if [ -f /etc/opendkim/SigningTable ] && ! grep -qF "*@${DOMAIN}" /etc/opendkim/SigningTable; then
        echo "*@${DOMAIN} ${SELECTOR}._domainkey.${DOMAIN}" >> /etc/opendkim/SigningTable
    fi
    if [ -f /etc/opendkim/TrustedHosts ] && ! grep -qF "${DOMAIN}" /etc/opendkim/TrustedHosts; then
        echo "${DOMAIN}" >> /etc/opendkim/TrustedHosts
    fi
    systemctl reload opendkim 2>/dev/null || systemctl restart opendkim 2>/dev/null || true
fi

# 3. Update Postfix sender_transport if present
if [ -f /etc/postfix/sender_transport ]; then
    if ! grep -qE "^@${DOMAIN}[[:space:]]" /etc/postfix/sender_transport; then
        TRANSPORT_TAG="smtp"
        if [ -f /etc/postfix/master.cf ] && [ -n "$SERVER_IP" ]; then
            MATCHED_TAG="$(awk -v ip="$SERVER_IP" '/^smtp[-_]?ip[0-9]*/{tag=$1} index($0, "smtp_bind_address=" ip){print tag; exit}' /etc/postfix/master.cf || true)"
            if [ -n "$MATCHED_TAG" ]; then
                TRANSPORT_TAG="$MATCHED_TAG"
            fi
        fi
        echo "@${DOMAIN} ${TRANSPORT_TAG}:" >> /etc/postfix/sender_transport
        postmap /etc/postfix/sender_transport 2>/dev/null || true
    fi
    systemctl reload postfix 2>/dev/null || true
fi

echo "DOMAIN_PROVISIONED"
"""


def provision_domain_on_server(
    server_ip: str,
    username: str,
    password: str,
    domain: str,
    ssh_port: int = 22,
    dkim_selector: str = "s2025",
) -> Dict[str, object]:
    """Ensure a domain is configured on the remote SMTP server (MariaDB + OpenDKIM + Postfix)."""
    clean_domain = domain.strip().lower()
    if not clean_domain or len(clean_domain) > 253 or ".." in clean_domain or not DOMAIN_RE.match(clean_domain):
        raise ValueError("Invalid domain name.")

    clean_selector = re.sub(r"[^A-Za-z0-9_-]", "", (dkim_selector or "s2025").strip()) or "s2025"
    token = uuid.uuid4().hex
    remote_script = f"/tmp/.mail_dom_add_{token}.sh"
    script_text = (
        PROVISION_DOMAIN_SCRIPT_TEMPLATE
        .replace("__DOMAIN__", clean_domain)
        .replace("__SELECTOR__", clean_selector)
        .replace("__SERVER_IP__", server_ip.strip())
        .replace("\r\n", "\n")
    )

    client = paramiko.SSHClient()
    client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    try:
        client.connect(
            hostname=server_ip.strip(),
            port=ssh_port,
            username=username.strip(),
            password=password,
            timeout=15,
            banner_timeout=15,
            auth_timeout=15,
        )
        sftp = client.open_sftp()
        try:
            with sftp.file(remote_script, "w") as sf:
                sf.write(script_text)
            sftp.chmod(remote_script, 0o700)
        finally:
            sftp.close()

        if username.strip() == "root":
            stdin, stdout, stderr = client.exec_command(f"bash {remote_script}", timeout=60)
            stdin.channel.shutdown_write()
        else:
            stdin, stdout, stderr = client.exec_command(f"sudo -S -p '' bash {remote_script}", timeout=60)
            stdin.write(f"{password}\n")
            stdin.flush()
            stdin.channel.shutdown_write()

        out = stdout.read().decode("utf-8", errors="replace").strip()
        err = stderr.read().decode("utf-8", errors="replace").strip()
        exit_code = stdout.channel.recv_exit_status()
        if exit_code != 0:
            raise RuntimeError(err or f"Remote domain provisioning failed with exit code {exit_code}.")

        return {"domain": clean_domain, "added": "DOMAIN_PROVISIONED" in out}
    finally:
        try:
            sftp = client.open_sftp()
            try:
                sftp.remove(remote_script)
            except OSError:
                pass
            sftp.close()
        except Exception:
            pass
        client.close()


def _resolve_server_identity(server_name: str, server_ip: str) -> Tuple[str, str]:
    """Resolve canonical Sr. No. and Server Provider from Server Sheet by name or IP."""
    from .excel_sheet_service import load_excel_workbook_data

    excel_data = load_excel_workbook_data()
    for srv in excel_data.get("all_servers", []):
        s_name = (srv.get("server_name") or "").strip()
        s_ip = (srv.get("ip") or "").strip()
        if server_name and s_name.lower() == server_name.strip().lower():
            return s_name, (srv.get("provider") or "").strip()
        if server_ip and s_ip == server_ip.strip():
            return s_name, (srv.get("provider") or "").strip()
    return server_name.strip(), ""


def ensure_domain_in_sheets(
    domain: str,
    server_name: str = "",
    provider: str = "",
    server_ip: str = "",
) -> None:
    """Ensure the domain is linked to the server in both Domains Sheet and Server Sheet."""
    from .domains_sheet_service import (
        create_safe_domains_backup,
        ensure_domains_workbook_exists,
        get_resolved_domains_path,
        serialize_domains_cell_value,
    )
    from .excel_sheet_service import (
        create_safe_backup,
        ensure_workbook_exists,
        get_resolved_path,
        load_excel_workbook_data,
    )
    from .domain_migration_service import _write_server_records_to_worksheet

    clean_domain = domain.strip().lower()
    if not clean_domain:
        return

    resolved_name, resolved_provider = _resolve_server_identity(server_name, server_ip)
    srv_label = resolved_name or server_name.strip()
    prov_label = provider.strip() or resolved_provider
    where_used_val = (
        f"{srv_label} ({prov_label})"
        if srv_label and prov_label and prov_label.lower() not in srv_label.lower()
        else (srv_label or server_ip.strip())
    )

    # 1. Domains Sheet: update Where used if found, or append a new row if missing
    dom_file = ensure_domains_workbook_exists(get_resolved_domains_path())
    if dom_file.exists():
        create_safe_domains_backup(dom_file)
        wb_dom = openpyxl.load_workbook(str(dom_file))
        found_in_dom = False
        first_ws = wb_dom[wb_dom.sheetnames[0]] if wb_dom.sheetnames else None
        for s_name in wb_dom.sheetnames:
            ws_d = wb_dom[s_name]
            for r_idx in range(2, (ws_d.max_row or 1) + 1):
                d_val = serialize_domains_cell_value(ws_d.cell(r_idx, 5).value).strip().lower()
                if d_val == clean_domain:
                    found_in_dom = True
                    cur_used = serialize_domains_cell_value(ws_d.cell(r_idx, 7).value).strip()
                    if where_used_val and (not cur_used or cur_used in ("—", "-")):
                        ws_d.cell(r_idx, 7).value = where_used_val
        if not found_in_dom and first_ws is not None:
            next_row = (first_ws.max_row or 1) + 1
            first_ws.cell(next_row, 5).value = clean_domain
            if where_used_val:
                first_ws.cell(next_row, 7).value = where_used_val
        wb_dom.save(str(dom_file))
        wb_dom.close()

    # 2. Server Sheet: ensure the domain is present under the target server
    if srv_label or server_ip.strip():
        srv_file = ensure_workbook_exists(get_resolved_path())
        if srv_file.exists():
            excel_data = load_excel_workbook_data()
            target_srv = None
            for s in excel_data.get("all_servers", []):
                if srv_label and (s.get("server_name") or "").strip().lower() == srv_label.lower():
                    target_srv = s
                    break
                if server_ip.strip() and (s.get("ip") or "").strip() == server_ip.strip():
                    target_srv = s
                    break
            if target_srv:
                existing_recs = list(target_srv.get("records", []))
                has_domain = any(
                    ((r.get("effective_domain") or r.get("domain") or "").strip().lower() == clean_domain)
                    for r in existing_recs
                )
                if not has_domain:
                    create_safe_backup(srv_file)
                    wb_srv = openpyxl.load_workbook(str(srv_file))
                    ws_name = target_srv.get("sheet_name")
                    if ws_name in wb_srv.sheetnames:
                        ws = wb_srv[ws_name]
                        is_smtp = "smtp" in ws_name.lower()
                        s_ip = (target_srv.get("ip") or server_ip).strip()
                        s_host = (target_srv.get("hostname") or f"mail.{clean_domain}").strip()
                        orig_indices = [int(r["row_index"]) for r in existing_recs if r.get("row_index")]
                        if not orig_indices:
                            orig_indices = [int(target_srv.get("start_row") or 2)]
                        if len(existing_recs) == 1 and not existing_recs[0].get("email_id") and not existing_recs[0].get("domain"):
                            existing_recs = []
                        existing_recs.append({
                            "ip": s_ip,
                            "effective_ip": s_ip,
                            "hostname": s_host,
                            "effective_hostname": s_host,
                            "domain": clean_domain,
                            "effective_domain": clean_domain,
                            "email_id": "",
                            "user_name": "",
                            "email_password": "",
                        })
                        _write_server_records_to_worksheet(
                            ws=ws,
                            is_smtp_sheet=is_smtp,
                            server_meta=target_srv,
                            records_to_write=existing_recs,
                            original_row_indices=orig_indices,
                            remark_override=(target_srv.get("remark") or "Done").strip() or "Done",
                        )
                        wb_srv.save(str(srv_file))
                    wb_srv.close()


def _sync_created_user_to_all_sheets(
    email: str,
    password: str,
    local_part: str,
    domain: str,
    server_ip: str,
    server_name: str = "",
    provider: str = "",
) -> None:
    """Add the newly created SMTP user to Users Sheet and sync to Server Sheet & Domains Sheet."""
    from .users_sheet_service import add_users_sheet_row
    from .domain_migration_service import sync_all_sheets_after_user_add

    resolved_name, resolved_provider = _resolve_server_identity(server_name, server_ip)
    final_server = resolved_name or server_name
    final_provider = provider or resolved_provider

    row_data = {
        "Users": email,
        "Password": password,
        "Account Type": "SMTP",
        "Full Name": local_part.strip().capitalize(),
        "Sr. No.": final_server,
        "Server Provider": final_provider,
    }

    add_users_sheet_row("SMTP Users", row_data)
    sync_all_sheets_after_user_add(sheet_name="SMTP Users", row_data=row_data)


def fetch_domain_dns_records(
    server_ip: str,
    username: str,
    password: str,
    domain: str,
    ssh_port: int = 22,
    dkim_selector: str = "s2025",
    helo_hostname: str = "",
) -> Dict[str, object]:
    """Fetch the live DKIM key (if present) from the server over SSH and generate full DNS records."""
    from ..models.profile import DomainEntry, MailPolicySettings
    from .dkim_parser import parse_dkim_txt_content
    from .dns_generator import generate_dns_for_domain

    clean_domain = domain.strip().lower()
    if not clean_domain or len(clean_domain) > 253 or ".." in clean_domain or not DOMAIN_RE.match(clean_domain):
        raise ValueError("Invalid domain name.")

    clean_selector = re.sub(r"[^A-Za-z0-9_-]", "", (dkim_selector or "s2025").strip()) or "s2025"
    dkim_public_key = ""
    resolved_helo = (helo_hostname or "").strip() or f"server.{clean_domain}"

    if server_ip.strip() and username.strip() and password:
        client = paramiko.SSHClient()
        client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
        try:
            client.connect(
                hostname=server_ip.strip(),
                port=ssh_port,
                username=username.strip(),
                password=password,
                timeout=15,
                banner_timeout=15,
                auth_timeout=15,
            )
            key_path = f"/etc/opendkim/keys/{clean_domain}/{clean_selector}.txt"
            read_cmd = f"cat '{key_path}' 2>/dev/null || true"
            if username.strip() != "root":
                read_cmd = f"sudo -S -p '' bash -c \"cat '{key_path}' 2>/dev/null || true\""
                stdin, stdout, _ = client.exec_command(read_cmd, timeout=20)
                stdin.write(f"{password}\n")
                stdin.flush()
                stdin.channel.shutdown_write()
            else:
                stdin, stdout, _ = client.exec_command(read_cmd, timeout=20)
                stdin.channel.shutdown_write()

            raw_txt = stdout.read().decode("utf-8", errors="replace").strip()
            if raw_txt:
                dkim_public_key = parse_dkim_txt_content(raw_txt) or ""
        finally:
            client.close()

    entry = DomainEntry(
        domain=clean_domain,
        assigned_ip=server_ip.strip(),
        assigned_helo=resolved_helo,
        dkim_public_key=dkim_public_key,
    )
    policy = MailPolicySettings(dkim_selector=clean_selector)
    block = generate_dns_for_domain(entry, domain_index=0, policy=policy)
    return block.to_dict()
