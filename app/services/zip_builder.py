import io
import zipfile
from ..models.profile import BuildProfile
from .template_engine import render_all_configs, render_phase_script, render_full_runbook
from .dns_generator import generate_all_dns

def build_zip_package(profile: BuildProfile) -> bytes:
    """
    Creates an in-memory ZIP package containing:
    - install.sh (master full installer)
    - scripts/phase_0_bootstrap.sh ... phase_9_verify.sh
    - configs/... (all server configuration files)
    - dns/dns-all.txt, dns/zone-<domain>.txt
    - profile.json
    """
    zip_buffer = io.BytesIO()
    
    with zipfile.ZipFile(zip_buffer, "w", zipfile.ZIP_DEFLATED) as zf:
        # 1. Master installer
        master_runbook = render_full_runbook(profile)
        zf.writestr("install.sh", master_runbook)

        # 2. Phase scripts
        for p in range(10):
            script_code = render_phase_script(p, profile)
            zf.writestr(f"scripts/phase_{p}.sh", script_code)

        # 3. Server Config Files
        configs = render_all_configs(profile)
        for dest_path, content in configs.items():
            # strip leading slash for zip paths: e.g. /etc/postfix/main.cf -> configs/etc/postfix/main.cf
            rel_path = "configs" + dest_path
            zf.writestr(rel_path, content)

        # 4. DNS Export
        dns_data = generate_all_dns(profile)
        zf.writestr("dns/dns-all.txt", dns_data["full_bind_text"])
        for d_dns in dns_data["domains_dns"]:
            zf.writestr(f"dns/zone-{d_dns['domain']}.txt", d_dns["bind_text"])

        # 5. Profile JSON
        zf.writestr("profile.json", profile.model_dump_json(indent=2))

    return zip_buffer.getvalue()
