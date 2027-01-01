import os
import json
import re
import datetime
from pathlib import Path
from typing import Dict, Any
from ..models.profile import BuildProfile
from .template_engine import render_all_configs, render_phase_script, render_full_runbook
from .dns_generator import generate_all_dns

BUILDS_DIR = Path(__file__).parent.parent.parent / "builds"

def sanitize_slug(name: str) -> str:
    s = re.sub(r'[^a-zA-Z0-9_\-]+', '-', name).strip('-').lower()
    return s or "mailserver"

def generate_readme_checklist(profile: BuildProfile) -> str:
    return f"""# Mail Server Deployment & Deliverability Checklist
**Build Profile**: {profile.profile_name}  
**Date**: {datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%d %H:%M:%S UTC')}  
**Primary Hostname**: {profile.server_defaults.default_hostname}  
**Primary Domain**: {profile.server_defaults.default_domain}  

---

## 1. External Prerequisites (Outside This Server)

### A. Reverse DNS (rDNS / PTR Records)
Set these at your VPS / Hosting provider control panel (e.g. Hetzner, OVH, AWS, Linode, DigitalOcean):
```text
{generate_ptr_table(profile)}
```

### B. Registrar / DNS Nameservers
1. Paste records from `dns/ALL-ZONES.txt` into your DNS provider (Cloudflare, Route53, Namecheap, GoDaddy).
2. Ensure apex `A` records and `MX` records resolve before requesting Let's Encrypt SSL.
3. If using placeholder DKIM keys, run Phase 1 on the server and update your DNS with the real `s2025._domainkey` public key.

### C. Port 25 Outbound Unblocking
- Many cloud providers (AWS, Linode, DigitalOcean, Vultr, Hetzner) block outbound port 25 by default.
- Submit a support ticket requesting to **unblock outbound TCP port 25 for SMTP**.
- Test with: `nc -vz smtp.gmail.com 25`

---

## 2. Server Installation Steps

### Option 1: One-Click Execution via GUI
Use the **SSH Execution Engine** in the web dashboard to run all 10 stages with live log streaming.

### Option 2: Command Line Runbook
Upload this build folder to your server:
```bash
scp -r ./builds/{get_build_dirname(profile)} root@{profile.ssh_config.host or '<SERVER_IP>'}:/root/
ssh root@{profile.ssh_config.host or '<SERVER_IP>'}
cd /root/{get_build_dirname(profile)}
chmod +x scripts/*.sh
bash scripts/99-all.sh
```

---

## 3. Post-Install Verification & Inboxing Checklist

- [ ] **Verify Listening Ports**: 25 (SMTP), 465 (SMTPS), 587 (Submission), 143/993 (IMAP), 110/995 (POP3), 8891 (OpenDKIM).
- [ ] **Test Anti-Open-Relay**: Attempt to send unauthenticated mail through port 25 to external recipient (must be REJECTED).
- [ ] **Test Virtual Auth**: Log into webmail (`/webmail`) or Thunderbird using user email and password.
- [ ] **Send Test Email**: Dispatch email to [mail-tester.com](https://www.mail-tester.com) or [check-auth@verifier.port25.com](mailto:check-auth@verifier.port25.com).
- [ ] **Verify Authentication Headers**: Confirm `SPF: PASS`, `DKIM: PASS`, `DMARC: PASS`, and `rDNS: PASS`.
- [ ] **Warmup Schedule**: Gradually increase outbound volume (e.g. Day 1: 50, Day 2: 100, Day 3: 200) - NEVER blast cold IPs with purchased lists.
"""

def generate_ptr_table(profile: BuildProfile) -> str:
    rows = []
    for ip in profile.ips:
        rows.append(f"{ip.ip:<20} -> {ip.helo_hostname}")
    return "\n".join(rows)

def get_build_dirname(profile: BuildProfile) -> str:
    now_str = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d")
    slug = sanitize_slug(profile.profile_name)
    return f"{now_str}-{slug}"

def export_build_folder(profile: BuildProfile) -> Path:
    """
    Exports the complete build directory on disk:
    builds/<date>-<name>/
      ├── inventory.json
      ├── domains.txt
      ├── README-CHECKLIST.md
      ├── dns/
      │   ├── ALL-ZONES.txt
      │   ├── ALL-FLATTENED.txt
      │   ├── PTR-RDNS-REQUEST-LIST.txt
      │   └── <domain>.txt
      ├── configs/
      └── scripts/
    """
    build_dir = BUILDS_DIR / get_build_dirname(profile)
    build_dir.mkdir(parents=True, exist_ok=True)

    # 1. inventory.json (never print passwords to public logs)
    inv_data = profile.model_dump()
    (build_dir / "inventory.json").write_text(json.dumps(inv_data, indent=2), encoding="utf-8")

    # 2. domains.txt
    domain_list = [d.domain.strip() for d in profile.domains if d.domain]
    (build_dir / "domains.txt").write_text("\n".join(domain_list) + "\n", encoding="utf-8")

    # 3. README-CHECKLIST.md
    checklist_md = generate_readme_checklist(profile)
    (build_dir / "README-CHECKLIST.md").write_text(checklist_md, encoding="utf-8")

    # 4. DNS records
    dns_dir = build_dir / "dns"
    dns_dir.mkdir(parents=True, exist_ok=True)
    dns_data = generate_all_dns(profile)

    (dns_dir / "ALL-ZONES.txt").write_text(dns_data["full_bind_text"], encoding="utf-8")
    (dns_dir / "ALL-FLATTENED.txt").write_text(dns_data["full_flattened_text"], encoding="utf-8")
    (dns_dir / "PTR-RDNS-REQUEST-LIST.txt").write_text(dns_data["ptr_list_text"], encoding="utf-8")

    for d_block in dns_data["domains_dns"]:
        dom_file = dns_dir / f"{d_block['domain']}.txt"
        dom_file.write_text(d_block["bind_text"], encoding="utf-8")

    # 5. Configs
    configs_dir = build_dir / "configs"
    configs = render_all_configs(profile)
    for dest_path, content in configs.items():
        rel_path = dest_path.lstrip("/")
        target_file = configs_dir / rel_path
        target_file.parent.mkdir(parents=True, exist_ok=True)
        target_file.write_text(content, encoding="utf-8")

    # 6. Scripts
    scripts_dir = build_dir / "scripts"
    scripts_dir.mkdir(parents=True, exist_ok=True)
    
    script_filenames = {
        0: "00-preflight.sh",
        1: "01-base.sh",
        2: "02-opendkim.sh",
        3: "03-postfix.sh",
        4: "04-mariadb.sh",
        5: "05-dovecot.sh",
        6: "06-webmail.sh",
        7: "07-ssl.sh",
        8: "08-harden-reload.sh",
        9: "09-verify.sh"
    }

    for p_id, fname in script_filenames.items():
        script_code = render_phase_script(p_id, profile)
        (scripts_dir / fname).write_text(script_code, encoding="utf-8")

    # Master runner 99-all.sh
    master_script = render_full_runbook(profile)
    (scripts_dir / "99-all.sh").write_text(master_script, encoding="utf-8")

    return build_dir
