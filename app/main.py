import os
import json
import asyncio
from pathlib import Path
from typing import Dict, Any, Optional
from fastapi import FastAPI, HTTPException, Response, Request, UploadFile, File
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, StreamingResponse, JSONResponse, FileResponse
from fastapi.staticfiles import StaticFiles

from .models.profile import BuildProfile, ValidationResult, SSHConfig
from .services.validator import validate_profile
from .services.dns_generator import generate_all_dns
from .services.template_engine import render_all_configs, render_full_runbook, render_phase_script
from .services.zip_builder import build_zip_package
from .services.build_exporter import export_build_folder
from .services.local_dkim import generate_local_dkim_keypair
from .services.ssh_runner import (
    test_ssh_connection,
    execute_phase_stream,
    execute_incremental_addition_stream,
    pull_remote_dkim_keys,
    send_test_email_over_ssh,
    check_remote_port_25,
    remove_domains_from_old_server_sync,
)
from .services.db import init_db, list_profiles, get_profile_by_id, save_profile, delete_profile_by_id, create_default_seed_profile
from .services.dns_validator import validate_all_dns
from .services.mongo_progress import (
    get_profile_progress,
    get_server_progress_by_ip,
    get_all_servers_progress_summary,
    list_all_server_builds,
    save_server_build,
    reset_profile_progress,
    record_build_start,
    SMTP_PHASE_ORDER,
    TESTING_PHASE_ORDER
)
from .services.csv_importer import parse_csv_to_profile, get_sample_csv
from .services.smtp_automation import (
    create_email_accounts_batch,
    provision_domain_on_server,
    ensure_domain_in_sheets,
    fetch_domain_dns_records,
)
from .services.excel_sheet_service import (
    load_excel_workbook_data,
    update_excel_cell,
    update_excel_batch,
    append_excel_row,
    delete_excel_row,
    add_excel_server,
    update_server_status,
    get_resolved_path,
    DEFAULT_EXCEL_PATH
)
from .services.domains_sheet_service import (
    load_domains_workbook_data,
    update_domains_cell,
    update_domains_batch,
    delete_domains_row,
    get_resolved_domains_path,
    DEFAULT_DOMAINS_PATH
)
from .services.users_sheet_service import (
    load_users_workbook_data,
    save_users_sheet_cell,
    save_users_batch_cells,
    add_users_sheet_row,
    edit_users_sheet_row,
    delete_users_sheet_row,
    get_resolved_users_path,
    DEFAULT_USERS_PATH
)
from .services.domain_migration_service import (
    resolve_users_and_old_servers_for_domains,
    enrich_profile_with_sheet_users,
    update_all_sheets_after_domain_move,
    sync_all_sheets_after_user_add,
    sync_all_sheets_after_user_edit,
    sync_all_sheets_after_user_delete,
    sync_all_sheets_after_add_server,
    sync_domains_batch_edits,
    sync_users_batch_edits,
    sync_excel_batch_edits,
)

# Initialize DB on startup
init_db()

app = FastAPI(
    title="Multi-Domain Multi-IP Mail Server Provisioner",
    description="Automated deployment and management GUI for Postfix, OpenDKIM, Dovecot, MariaDB, and Certbot",
    version="1.0.0"
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

@app.middleware("http")
async def add_no_cache_headers(request: Request, call_next):
    response = await call_next(request)
    if (request.url.path.startswith("/static") or request.url.path == "/" 
        or request.url.path.startswith("/api/excel-sheet") 
        or request.url.path.startswith("/api/domains-sheet")
        or request.url.path.startswith("/api/users-sheet")) :
        response.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
        response.headers["Pragma"] = "no-cache"
        response.headers["Expires"] = "0"
    return response

STATIC_DIR = Path(__file__).parent / "static"
STATIC_DIR.mkdir(parents=True, exist_ok=True)

# Profile Endpoints
@app.get("/api/profiles")
def get_profiles():
    return {"profiles": list_profiles()}

@app.get("/api/profiles/{profile_id}")
def get_profile(profile_id: str):
    prof = get_profile_by_id(profile_id)
    if not prof:
        raise HTTPException(status_code=404, detail="Profile not found")
    return prof

@app.post("/api/profiles")
def upsert_profile(profile: BuildProfile):
    saved = save_profile(profile)
    return {"status": "saved", "profile": saved}

@app.delete("/api/profiles/{profile_id}")
def delete_profile(profile_id: str):
    reset_profile_progress(profile_id)
    success = delete_profile_by_id(profile_id)
    if not success:
        raise HTTPException(status_code=404, detail="Profile not found")
    return {"status": "deleted", "id": profile_id}

@app.get("/api/import/csv/sample")
def download_sample_csv_endpoint(build_type: str = "smtp"):
    filename, csv_content = get_sample_csv(build_type)
    return Response(
        content=csv_content,
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "no-cache, no-store, must-revalidate",
        },
    )

@app.post("/api/import/csv")
def import_csv_endpoint(payload: Dict[str, Any]):
    csv_text = payload.get("csv_text", "")
    users_per_domain = payload.get("users_per_domain", 1)
    if not csv_text:
        raise HTTPException(status_code=400, detail="CSV content is empty")
    try:
        base_profile = None
        if "profile" in payload and payload["profile"]:
            base_profile = BuildProfile(**payload["profile"])
        profile, stats = parse_csv_to_profile(csv_text, base_profile, users_per_domain)
        return {
            "status": "success",
            "profile": profile,
            "stats": stats
        }
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"CSV Parsing Error: {str(e)}")

# Validation Endpoint
@app.post("/api/validate", response_model=ValidationResult)
def validate_endpoint(profile: BuildProfile):
    return validate_profile(profile)

# Generation Endpoints
@app.post("/api/generate/dns")
def generate_dns_endpoint(profile: BuildProfile):
    validation = validate_profile(profile)
    dns_result = generate_all_dns(profile)
    return {
        "valid": validation.valid,
        "validation": validation,
        "dns": dns_result
    }

@app.post("/api/generate/configs")
def generate_configs_endpoint(profile: BuildProfile):
    configs = render_all_configs(profile)
    return {
        "count": len(configs),
        "configs": configs
    }

@app.post("/api/generate/runbook")
def generate_runbook_endpoint(profile: BuildProfile):
    runbook = render_full_runbook(profile)
    return {
        "runbook": runbook
    }

@app.post("/api/export/zip")
def export_zip_endpoint(profile: BuildProfile):
    zip_bytes = build_zip_package(profile)
    safe_name = "".join(c if c.isalnum() or c in ("-", "_") else "_" for c in profile.profile_name)
    filename = f"mailserver_{safe_name}.zip"
    return Response(
        content=zip_bytes,
        media_type="application/zip",
        headers={
            "Content-Disposition": f"attachment; filename={filename}"
        }
    )

@app.post("/api/export/build-folder")
def export_build_folder_endpoint(profile: BuildProfile):
    target_path = export_build_folder(profile)
    return {
        "status": "success",
        "path": str(target_path),
        "relative_path": f"builds/{target_path.name}"
    }

@app.post("/api/dkim/generate-local")
def generate_local_dkim_endpoint(profile: BuildProfile):
    bits = profile.policy.dkim_bits or 2048
    count = 0
    for dom in profile.domains:
        priv_pem, pub_b64 = generate_local_dkim_keypair(bits=bits)
        dom.dkim_private_key = priv_pem
        dom.dkim_public_key = pub_b64
        count += 1
    save_profile(profile)
    return {
        "status": "success",
        "generated_count": count,
        "profile": profile
    }

# SSH Management Endpoints
@app.post("/api/ssh/test")
def test_ssh_endpoint(ssh_config: SSHConfig):
    result = test_ssh_connection(ssh_config)
    return result

@app.post("/api/ssh/check-port25")
def check_port25_endpoint(ssh_config: SSHConfig):
    return check_remote_port_25(ssh_config)

@app.post("/api/ssh/pull-dkim")
def pull_dkim_endpoint(profile: BuildProfile):
    try:
        keys_map = pull_remote_dkim_keys(profile)
        updated_count = 0
        for dom in profile.domains:
            if dom.domain in keys_map and keys_map[dom.domain]:
                dom.dkim_public_key = keys_map[dom.domain]
                updated_count += 1
        save_profile(profile)
        return {
            "success": True,
            "updated_count": updated_count,
            "keys": keys_map,
            "profile": profile
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

@app.post("/api/ssh/send-test-mail")
def send_test_mail_endpoint(payload: Dict[str, Any]):
    profile_data = payload.get("profile")
    recipient = payload.get("recipient", "makarand@example.org")
    domain = payload.get("domain")
    is_retry = bool(payload.get("is_retry", False))
    if not profile_data:
        raise HTTPException(status_code=400, detail="Profile data is required")
    try:
        profile = BuildProfile(**profile_data)
        result = send_test_email_over_ssh(profile, recipient, domain=domain, is_retry=is_retry)
        return result
    except Exception as e:
        return {
            "success": False,
            "port_25_blocked": False,
            "error": str(e),
            "output": f"Error sending test mail: {str(e)}"
        }

@app.post("/api/ssh/execute-phase")
async def execute_phase_endpoint(request: Request):
    data = await request.json()
    phase_id = data.get("phase_id", 0)
    profile_data = data.get("profile")
    if not profile_data:
        raise HTTPException(status_code=400, detail="Profile data is required")
    
    profile = BuildProfile(**profile_data)

    async def event_generator():
        async for item in execute_phase_stream(phase_id, profile):
            yield f"data: {json.dumps(item)}\n\n"
        yield "data: [DONE]\n\n"

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream"
    )

@app.post("/api/ssh/execute-all")
async def execute_all_endpoint(request: Request):
    data = await request.json()
    profile_data = data.get("profile")
    stop_on_error = data.get("stop_on_error", True)
    if not profile_data:
        raise HTTPException(status_code=400, detail="Profile data is required")

    profile = BuildProfile(**profile_data)

    async def event_generator():
        for phase_id in range(10):
            has_error = False
            async for item in execute_phase_stream(phase_id, profile):
                yield f"data: {json.dumps(item)}\n\n"
                if item.get("type") == "status" and item.get("status") == "failed":
                    has_error = True

            if has_error and stop_on_error:
                yield f"data: {json.dumps({'type': 'error', 'message': f'Stopping execution due to failure in Phase {phase_id}.'})}\n\n"
                break
            
            await asyncio.sleep(0.5)

        yield "data: [DONE]\n\n"

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream"
    )

@app.get("/api/progress/{profile_id}")
def get_progress_endpoint(profile_id: str):
    return get_profile_progress(profile_id)

@app.get("/api/progress/ip/{server_ip}")
def get_progress_by_ip_endpoint(server_ip: str):
    return get_server_progress_by_ip(server_ip)

@app.get("/api/servers/builds")
def list_server_builds_endpoint():
    return {"builds": list_all_server_builds()}

@app.get("/api/servers/builds/{server_ip}")
def get_server_build_by_ip_endpoint(server_ip: str):
    prog = get_server_progress_by_ip(server_ip)
    return prog

@app.post("/api/servers/builds/save")
def save_server_build_endpoint(payload: Dict[str, Any]):
    profile_data = payload.get("profile_data") or payload.get("profile")
    if not profile_data:
        raise HTTPException(status_code=400, detail="profile_data is required")
    build_type = payload.get("build_type", "smtp")
    status = payload.get("status", "completed")
    last_step = payload.get("last_step", "Completed")
    last_phase = payload.get("last_phase")
    completion_percentage = payload.get("completion_percentage")
    doc = save_server_build(
        profile_data=profile_data,
        build_type=build_type,
        status=status,
        last_step=last_step,
        last_phase=last_phase,
        completion_percentage=completion_percentage
    )
    return {"status": "saved", "build": doc}

@app.get("/api/servers/progress-summary")
def get_servers_progress_summary_endpoint():
    return get_all_servers_progress_summary()

@app.post("/api/progress/reset/{profile_id}")
def reset_progress_endpoint(profile_id: str):
    success = reset_profile_progress(profile_id)
    return {"status": "reset", "success": success}

@app.post("/api/dns/validate")
def validate_dns_endpoint(profile: BuildProfile):
    res = validate_all_dns(profile)
    return res

@app.post("/api/ssh/add-domain-users")
async def add_domain_users_endpoint(request: Request):
    data = await request.json()
    ssh_config_data = data.get("ssh_config")
    new_domains_data = data.get("new_domains") or []
    default_domain = data.get("default_domain", "")
    db_root_password = data.get("db_root_password", "")
    webmail_admin_password = data.get("webmail_admin_password", "")
    skip_ssl = data.get("skip_ssl", False)
    dkim_selector = data.get("dkim_selector", "s2025")

    if not ssh_config_data or not new_domains_data:
        raise HTTPException(status_code=400, detail="ssh_config and new_domains list are required")

    ssh_config = SSHConfig(**ssh_config_data)

    async def event_generator():
        async for item in execute_incremental_addition_stream(
            ssh_config=ssh_config,
            new_domains=new_domains_data,
            default_domain=default_domain,
            db_root_password=db_root_password,
            webmail_admin_password=webmail_admin_password,
            skip_ssl=skip_ssl,
            dkim_selector=dkim_selector
        ):
            yield f"data: {json.dumps(item)}\n\n"
        yield "data: [DONE]\n\n"

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream"
    )

@app.post("/api/ssh/execute-resume")
async def execute_resume_endpoint(request: Request):
    data = await request.json()
    profile_data = data.get("profile")
    resume_from_phase = data.get("resume_from_phase")
    build_type = data.get("build_type")
    stop_on_error = data.get("stop_on_error", True)

    if not profile_data:
        raise HTTPException(status_code=400, detail="Profile data is required")

    profile = BuildProfile(**profile_data)
    
    prog = get_profile_progress(profile.id)
    if not prog.get("has_progress") and profile.ssh_config.host:
        ip_prog = get_server_progress_by_ip(profile.ssh_config.host)
        if ip_prog.get("has_progress"):
            prog = ip_prog

    if not build_type:
        build_type = prog.get("build_type") or ("testing" if (resume_from_phase is not None and resume_from_phase in TESTING_PHASE_ORDER) else "smtp")

    completed_phases = set(prog.get("completed_phases", []))

    if build_type == "testing":
        target_phases = list(TESTING_PHASE_ORDER)
    else:
        target_phases = list(SMTP_PHASE_ORDER)

    if resume_from_phase is not None:
        try:
            r_phase = int(resume_from_phase)
            if r_phase in target_phases:
                idx = target_phases.index(r_phase)
                phases_to_run = target_phases[idx:]
            else:
                phases_to_run = [p for p in target_phases if p not in completed_phases]
        except Exception:
            phases_to_run = [p for p in target_phases if p not in completed_phases]
    else:
        phases_to_run = [p for p in target_phases if p not in completed_phases]

    if not phases_to_run:
        phases_to_run = target_phases

    async def event_generator():
        record_build_start(
            profile_id=profile.id,
            server_host=profile.ssh_config.host,
            domain_names=[d.domain for d in profile.domains],
            build_type=build_type,
            profile_data=profile.model_dump()
        )
        for phase_id in phases_to_run:
            has_error = False
            async for item in execute_phase_stream(phase_id, profile):
                yield f"data: {json.dumps(item)}\n\n"
                if item.get("type") == "status" and item.get("status") == "failed":
                    has_error = True

            if has_error and stop_on_error:
                yield f"data: {json.dumps({'type': 'error', 'message': f'Stopping execution due to failure in Phase {phase_id}.'})}\n\n"
                break

            await asyncio.sleep(0.5)

        yield "data: [DONE]\n\n"

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream"
    )

@app.get("/api/dashboard/stats")
def get_dashboard_stats_endpoint(
    excel_path: Optional[str] = None,
    domains_path: Optional[str] = None,
    users_path: Optional[str] = None
):
    # 1. Load Excel Server Sheet Data
    try:
        excel_data = load_excel_workbook_data(excel_path)
    except Exception as e:
        print(f"Warning: load_excel_workbook_data failed in dashboard stats: {e}")
        excel_data = {"all_servers": [], "summary": {"total_unique_ips": 0}}

    all_servers = excel_data.get("all_servers", [])
    
    total_servers = len(all_servers)
    done_servers = sum(1 for s in all_servers if (s.get("remark") or "").strip().lower() in ["done", "completed", "success", "finished"])
    remaining_servers = total_servers - done_servers
    total_unique_ips = excel_data.get("summary", {}).get("total_unique_ips", 0)
    
    # 2. Load Domains Sheet Data
    try:
        domains_data = load_domains_workbook_data(domains_path)
    except Exception as e:
        print(f"Warning: load_domains_workbook_data failed in dashboard stats: {e}")
        domains_data = {"summary": {}, "groups_list": [], "groups_dict": {}, "sheet_names": ["Sheet1"], "all_domains": []}

    domains_summary = domains_data.get("summary", {})
    domain_groups_list = domains_data.get("groups_list") or domains_summary.get("groups_list", [])
    domain_groups_dict = domains_data.get("groups_dict") or domains_summary.get("groups_dict", {})
    domain_sheet_names = domains_data.get("sheet_names") or ["Sheet1"]
    
    # Domain split
    gw_domains = domains_summary.get("google_workspace_domains", 0)
    smtp_domains = domains_summary.get("smtp_domains", 0)
    testing_domains = domains_summary.get("testing_domains", 0)
    zoho_domains = domains_summary.get("zoho_domains", 0)
    ms365_domains = domains_summary.get("microsoft_365_domains", 0)
    unassigned_domains = domains_summary.get("unassigned_domains", 0)
    
    total_domains = sum(g.get("count", 0) for g in domain_groups_list) if domain_groups_list else (domains_summary.get("total_domains", 0) or len(domains_data.get("all_domains", [])))
    
    # 3. Load Users Sheet Data
    try:
        users_data = load_users_workbook_data(users_path)
    except Exception as e:
        print(f"Warning: load_users_workbook_data failed in dashboard stats: {e}")
        users_data = {"summary": {}, "groups_list": [], "groups_dict": {}, "sheet_names": [], "sheets": {}}

    users_summary = users_data.get("summary", {})
    user_groups_list = users_data.get("groups_list") or users_summary.get("groups_list", [])
    user_groups_dict = users_data.get("groups_dict") or users_summary.get("groups_dict", {})
    user_sheet_names = users_data.get("sheet_names") or users_summary.get("sheet_names", [])
    
    smtp_users = users_summary.get("smtp_users", 0)
    gw_users = users_summary.get("google_workspace_users", 0)
    zoho_users = users_summary.get("zoho_users", 0)
    ms365_users = users_summary.get("microsoft_365_users", 0)
    unassigned_users = users_summary.get("unassigned_users", 0)
    
    total_users = sum(g.get("count", 0) for g in user_groups_list) if user_groups_list else (users_summary.get("total_users", 0))

    # 4. Format server list for Dashboard
    dashboard_servers = []
    remaining_servers_list = []
    for s in all_servers:
        is_done = (s.get("remark") or "").strip().lower() in ["done", "completed", "success", "finished"]
        srv_item = {
            "id": s.get("server_id"),
            "server_id": s.get("server_id"),
            "server_name": s.get("server_name"),
            "sheet_name": s.get("sheet_name"),
            "server_type": s.get("server_type", "SMTP Server"),
            "provider": s.get("provider", "OVH"),
            "server_ip": s.get("ip") or (s.get("ips_list")[0] if s.get("ips_list") else ""),
            "hostname": s.get("server_hostname") or s.get("hostname") or "",
            "domain": s.get("domain") or (s.get("domains_list")[0] if s.get("domains_list") else ""),
            "purchase_date": s.get("purchase_date") or "",
            "remark": s.get("remark", "Remaining"),
            "is_done": is_done,
            "all_ips": s.get("ips_list", []),
            "all_domains": s.get("domains_list", []),
            "ip_count": len(s.get("ips_list", [])),
            "domain_count": len(s.get("domains_list", [])),
            "total_mailboxes": s.get("total_mailboxes", 0),
            "ssh_login": s.get("ssh_login", "ubuntu"),
            "ssh_password": s.get("ssh_password", ""),
            "records": s.get("records", [])
        }
        dashboard_servers.append(srv_item)
        if not is_done:
            remaining_servers_list.append(srv_item)

    # 5. Extract unassigned domains and full domain items
    all_domains_raw = domains_data.get("all_domains", [])
    dashboard_domains = []
    unassigned_domains_list = []
    for d in all_domains_raw:
        d_item = {
            "domain": d.get("domain", ""),
            "source_domain": d.get("source_domain", ""),
            "website": d.get("website", ""),
            "where_used": d.get("where_used", ""),
            "is_assigned": bool(d.get("is_assigned")),
            "server_name": d.get("server_name", ""),
            "server_ip": d.get("server_ip", ""),
            "server_used": d.get("server_used", ""),
            "group_name": d.get("group_name", ""),
            "row_index": d.get("row_index", 0)
        }
        dashboard_domains.append(d_item)
        if not d_item["is_assigned"]:
            unassigned_domains_list.append(d_item)

    # 6. Extract all user accounts across sheets
    dashboard_users = []
    for s_name in user_sheet_names:
        s_obj = users_data.get("sheets", {}).get(s_name, {})
        for r in s_obj.get("rows", []):
            dashboard_users.append({
                "user": r.get("user", ""),
                "sheet_name": s_name,
                "account_type": r.get("account_type", "") or s_name,
                "server_name": r.get("server_name", ""),
                "server_provider": r.get("server_provider", ""),
                "row_index": r.get("row_index", 0)
            })

    return {
        "totals": {
            "server_count": total_servers,
            "remaining_count": remaining_servers,
            "done_count": done_servers,
            "ip_count": total_unique_ips,
            "domain_count": total_domains,
            "user_count": total_users
        },
        "domain_split": {
            "total": total_domains,
            "google_workspace": gw_domains,
            "smtp": smtp_domains,
            "testing": testing_domains,
            "zoho": zoho_domains,
            "microsoft_365": ms365_domains,
            "unassigned": unassigned_domains,
            "sheet_names": domain_sheet_names,
            "groups": domain_groups_list,
            "groups_dict": domain_groups_dict
        },
        "user_split": {
            "total": total_users,
            "smtp": smtp_users,
            "google_workspace": gw_users,
            "zoho": zoho_users,
            "microsoft_365": ms365_users,
            "unassigned": unassigned_users,
            "sheet_names": user_sheet_names,
            "groups": user_groups_list,
            "groups_dict": user_groups_dict
        },
        "servers": dashboard_servers,
        "remaining_servers": remaining_servers_list,
        "unassigned_domains": unassigned_domains_list,
        "all_domains": dashboard_domains,
        "all_users": dashboard_users,
        "last_sync_time": users_data.get("last_modified") or domains_data.get("last_modified") or excel_data.get("last_modified") or "Just now",
        "excel_data": excel_data,
        "domains_summary": domains_summary,
        "users_summary": users_summary,
        "progress_summary": get_all_servers_progress_summary()
    }

# ==============================================================================
# Excel Server Sheet Endpoints
# ==============================================================================

@app.get("/api/excel-sheet/data")
def get_excel_sheet_data(file_path: Optional[str] = None):
    try:
        data = load_excel_workbook_data(file_path)
        data["progress_summary"] = get_all_servers_progress_summary()
        return data
    except FileNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to load Excel file: {str(e)}")

@app.post("/api/excel-sheet/save-cell")
def save_excel_cell_endpoint(payload: Dict[str, Any]):
    sheet_name = payload.get("sheet_name")
    row = payload.get("row")
    col = payload.get("col")
    value = payload.get("value")
    file_path = payload.get("file_path")

    if not sheet_name or row is None or col is None:
        raise HTTPException(status_code=400, detail="sheet_name, row, and col are required")

    try:
        res = update_excel_cell(sheet_name, int(row), int(col), value, file_path)
        return res
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to save cell: {str(e)}")

@app.post("/api/excel-sheet/save-batch")
@app.post("/api/excel-sheet/update-batch")
def save_excel_batch_endpoint(payload: Dict[str, Any]):
    edits = payload.get("edits") or payload.get("updates") or []
    file_path = payload.get("file_path")
    domains_path = payload.get("domains_path")
    users_path = payload.get("users_path")

    if not isinstance(edits, list):
        raise HTTPException(status_code=400, detail="edits must be a list")

    try:
        res = update_excel_batch(edits, file_path)
        is_isolated_temp = bool(
            file_path
            and Path(str(file_path)).resolve() != Path(DEFAULT_EXCEL_PATH).resolve()
            and not domains_path
            and not users_path
        )
        if not is_isolated_temp:
            sync_res = sync_excel_batch_edits(
                edits=edits,
                excel_path=file_path,
                domains_path=domains_path,
                users_path=users_path,
            )
            res["excel_data"] = sync_res["excel_data"]
            res["domains_data"] = sync_res["domains_data"]
            res["users_data"] = sync_res["users_data"]
        else:
            res["excel_data"] = load_excel_workbook_data(file_path)
        res["success"] = True
        return res
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to save batch edits: {str(e)}")

@app.post("/api/servers/resolve-moved-domains")
def resolve_moved_domains_endpoint(payload: Dict[str, Any]):
    domains = payload.get("domains") or []
    new_server_ip = str(payload.get("ip") or payload.get("new_server_ip") or "").strip()
    new_server_id = str(payload.get("server_id") or payload.get("new_server_id") or "").strip()
    new_server_name = str(payload.get("server_name") or payload.get("new_server_name") or "").strip()
    new_sheet_name = str(payload.get("sheet_name") or payload.get("new_sheet_name") or "").strip()
    new_start_row = payload.get("row") or payload.get("start_row")
    excel_path = payload.get("excel_path") or payload.get("file_path")
    domains_path = payload.get("domains_path")
    users_path = payload.get("users_path")

    try:
        plan = resolve_users_and_old_servers_for_domains(
            domains=domains if isinstance(domains, list) else None,
            new_server_ip=new_server_ip,
            new_server_id=new_server_id,
            new_server_name=new_server_name,
            new_sheet_name=new_sheet_name,
            new_start_row=int(new_start_row) if new_start_row else None,
            excel_path=excel_path,
            domains_path=domains_path,
            users_path=users_path,
        )
        return {"status": "success", **plan}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to resolve moved domains: {str(e)}")


@app.post("/api/servers/migrate-domains")
def migrate_domains_endpoint(payload: Dict[str, Any]):
    profile_data = payload.get("profile")
    new_server_ip = str(payload.get("ip") or payload.get("new_server_ip") or "").strip()
    new_server_id = str(payload.get("server_id") or payload.get("new_server_id") or "").strip()
    new_server_name = str(payload.get("server_name") or payload.get("new_server_name") or "").strip()
    new_sheet_name = str(payload.get("sheet_name") or payload.get("new_sheet_name") or "").strip()
    new_start_row = payload.get("row") or payload.get("start_row")
    status = str(payload.get("status") or "Done").strip()
    run_old_server_ssh = payload.get("run_old_server_ssh", True)
    excel_path = payload.get("excel_path") or payload.get("file_path")
    domains_path = payload.get("domains_path")
    users_path = payload.get("users_path")

    try:
        profile_obj = BuildProfile(**profile_data) if isinstance(profile_data, dict) else None
        doms = (
            [d.domain for d in profile_obj.domains if d.domain]
            if (profile_obj and profile_obj.domains)
            else payload.get("domains")
        )
        plan = resolve_users_and_old_servers_for_domains(
            domains=doms,
            new_server_ip=new_server_ip or (profile_obj.ssh_config.host if profile_obj else ""),
            new_server_id=new_server_id,
            new_server_name=new_server_name or (profile_obj.profile_name if profile_obj else ""),
            new_sheet_name=new_sheet_name,
            new_start_row=int(new_start_row) if new_start_row else None,
            excel_path=excel_path,
            domains_path=domains_path,
            users_path=users_path,
        )
        ssh_results = []
        if run_old_server_ssh:
            for old_srv in plan.get("old_servers_to_clean", []):
                ssh_results.append(remove_domains_from_old_server_sync(old_srv))

        sheet_res = update_all_sheets_after_domain_move(
            profile=profile_obj,
            new_server_ip=new_server_ip,
            new_server_id=new_server_id,
            new_server_name=new_server_name,
            new_sheet_name=new_sheet_name,
            new_start_row=int(new_start_row) if new_start_row else None,
            status=status,
            excel_path=excel_path,
            domains_path=domains_path,
            users_path=users_path,
        )
        sheet_res["old_server_ssh_results"] = ssh_results
        return sheet_res
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to migrate domains: {str(e)}")


@app.post("/api/excel-sheet/update-server-status")
def update_server_status_endpoint(payload: Dict[str, Any]):
    sheet_name = payload.get("sheet_name")
    row = payload.get("row")
    status = payload.get("status", "Done")
    ip = payload.get("ip")
    server_name = payload.get("server_name")
    file_path = payload.get("file_path")
    domains_path = payload.get("domains_path")
    users_path = payload.get("users_path")
    profile_data = payload.get("profile")

    try:
        res = update_server_status(
            sheet_name=sheet_name,
            row=row,
            status=status,
            ip=ip,
            server_name=server_name,
            custom_path=file_path
        )
        # If marking a server as Done/Completed, check if any domains on this server
        # are still present on an old server in Server Sheet / Domains Sheet / Users Sheet,
        # and if so, clean the old server via SSH and update all 3 sheets.
        is_isolated_temp_excel = bool(
            file_path
            and Path(str(file_path)).resolve() != Path(DEFAULT_EXCEL_PATH).resolve()
            and not domains_path
            and not users_path
            and not profile_data
        )
        if not is_isolated_temp_excel and str(status or "").strip().lower() in ("done", "completed", "success", "finished"):
            try:
                profile_obj = BuildProfile(**profile_data) if isinstance(profile_data, dict) else None
                plan = resolve_users_and_old_servers_for_domains(
                    domains=[d.domain for d in profile_obj.domains if d.domain] if (profile_obj and profile_obj.domains) else None,
                    new_server_ip=str(ip or (profile_obj.ssh_config.host if profile_obj else "")).strip(),
                    new_server_name=str(server_name or (profile_obj.profile_name if profile_obj else "")).strip(),
                    new_sheet_name=str(sheet_name or "").strip(),
                    new_start_row=int(row) if row else None,
                    excel_path=file_path,
                    domains_path=domains_path,
                    users_path=users_path,
                )
                old_servers = plan.get("old_servers_to_clean", [])
                ssh_results = []
                for old_srv in old_servers:
                    ssh_results.append(remove_domains_from_old_server_sync(old_srv))
                mig_res = update_all_sheets_after_domain_move(
                    profile=profile_obj,
                    new_server_ip=str(ip or "").strip(),
                    new_server_name=str(server_name or "").strip(),
                    new_sheet_name=str(sheet_name or "").strip(),
                    new_start_row=int(row) if row else None,
                    status=status,
                    excel_path=file_path,
                    domains_path=domains_path,
                    users_path=users_path,
                )
                res["data"] = mig_res.get("excel_data", res.get("data"))
                res["migration"] = {
                    "moved_domains": mig_res.get("moved_domains", []),
                    "old_servers_cleaned": mig_res.get("old_servers_cleaned", []),
                    "old_server_ssh_results": ssh_results,
                    "domains_data": mig_res.get("domains_data"),
                    "users_data": mig_res.get("users_data"),
                }
                res["excel_data"] = mig_res.get("excel_data")
                res["domains_data"] = mig_res.get("domains_data")
                res["users_data"] = mig_res.get("users_data")
            except Exception as mig_err:
                res["migration_warning"] = str(mig_err)

        return res
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to update server status: {str(e)}")

@app.post("/api/excel-sheet/add-server")
def add_excel_server_endpoint(payload: Dict[str, Any]):
    sheet_name = payload.get("sheet_name")
    server_data = payload.get("server_data", {})
    file_path = payload.get("file_path")
    domains_path = payload.get("domains_path")
    users_path = payload.get("users_path")

    if not sheet_name or not isinstance(server_data, dict):
        raise HTTPException(status_code=400, detail="sheet_name and server_data object are required")

    try:
        res = add_excel_server(sheet_name, server_data, file_path)
        sync_res = sync_all_sheets_after_add_server(
            sheet_name=sheet_name,
            server_data=server_data,
            excel_path=file_path,
            domains_path=domains_path,
            users_path=users_path,
        )
        res["success"] = True
        res["excel_data"] = sync_res["excel_data"]
        res["domains_data"] = sync_res["domains_data"]
        res["users_data"] = sync_res["users_data"]
        return res
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to add server: {str(e)}")

@app.post("/api/excel-sheet/add-row")
def add_excel_row_endpoint(payload: Dict[str, Any]):
    sheet_name = payload.get("sheet_name")
    row_values = payload.get("row_values", [])
    file_path = payload.get("file_path")

    if not sheet_name or not isinstance(row_values, list):
        raise HTTPException(status_code=400, detail="sheet_name and row_values list are required")

    try:
        res = append_excel_row(sheet_name, row_values, file_path)
        return res
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to add row: {str(e)}")

@app.post("/api/excel-sheet/delete-row")
def delete_excel_row_endpoint(payload: Dict[str, Any]):
    sheet_name = payload.get("sheet_name")
    row_index = payload.get("row_index")
    file_path = payload.get("file_path")
    domains_path = payload.get("domains_path")
    users_path = payload.get("users_path")

    if not sheet_name or row_index is None:
        raise HTTPException(status_code=400, detail="sheet_name and row_index are required")

    try:
        res = delete_excel_row(sheet_name, int(row_index), file_path)
        excel_data = load_excel_workbook_data(file_path)
        domains_data = load_domains_workbook_data(domains_path)
        users_data = load_users_workbook_data(users_path)
        return {
            **res,
            "excel_data": excel_data,
            "domains_data": domains_data,
            "users_data": users_data
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to delete row: {str(e)}")

@app.post("/api/excel-sheet/reload")
def reload_excel_sheet_endpoint(payload: Dict[str, Any] = None):
    file_path = payload.get("file_path") if payload else None
    try:
        data = load_excel_workbook_data(file_path)
        return {"status": "reloaded", "data": data}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to reload Excel file: {str(e)}")

@app.post("/api/excel-sheet/upload")
async def upload_excel_file_endpoint(file: UploadFile = File(...)):
    try:
        uploads_dir = Path(__file__).parent.parent / "uploads"
        uploads_dir.mkdir(parents=True, exist_ok=True)
        target_path = uploads_dir / file.filename
        content = await file.read()
        with open(target_path, "wb") as f:
            f.write(content)
        data = load_excel_workbook_data(str(target_path))
        return {
            "status": "uploaded",
            "file_path": str(target_path),
            "data": data
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to upload Excel file: {str(e)}")

@app.get("/api/excel-sheet/export")
def export_excel_file_endpoint(file_path: Optional[str] = None):
    path = get_resolved_path(file_path)
    if not path.exists():
        raise HTTPException(status_code=404, detail="File not found")
    return FileResponse(
        path=str(path),
        filename=path.name,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    )

# ==============================================================================
# Domains Sheet Endpoints (Domains_Details_Main_Demo.xlsx)
# ==============================================================================

@app.get("/api/domains-sheet/data")
def get_domains_sheet_data(file_path: Optional[str] = None):
    try:
        data = load_domains_workbook_data(file_path)
        return data
    except FileNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to load Domains Excel file: {str(e)}")

@app.post("/api/domains-sheet/save-cell")
def save_domains_cell_endpoint(payload: Dict[str, Any]):
    sheet_name = payload.get("sheet_name", "Sheet1")
    row = payload.get("row")
    col = payload.get("col")
    value = payload.get("value")
    file_path = payload.get("file_path")

    if row is None or col is None:
        raise HTTPException(status_code=400, detail="row and col are required")

    try:
        res = update_domains_cell(sheet_name, int(row), int(col), value, file_path)
        return res
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to save domain cell: {str(e)}")

@app.post("/api/domains-sheet/save-batch")
@app.post("/api/domains-sheet/update-batch")
def save_domains_batch_endpoint(payload: Dict[str, Any]):
    edits = payload.get("edits") or payload.get("updates") or []
    file_path = payload.get("file_path")
    excel_path = payload.get("excel_path")
    users_path = payload.get("users_path")

    if not isinstance(edits, list):
        raise HTTPException(status_code=400, detail="edits must be a list")

    try:
        res = update_domains_batch(edits, file_path)
        is_isolated_temp = bool(
            file_path
            and Path(str(file_path)).resolve() != Path(DEFAULT_DOMAINS_PATH).resolve()
            and not excel_path
            and not users_path
        )
        if not is_isolated_temp:
            sync_res = sync_domains_batch_edits(
                edits=edits,
                excel_path=excel_path,
                domains_path=file_path,
                users_path=users_path,
            )
            res["excel_data"] = sync_res["excel_data"]
            res["domains_data"] = sync_res["domains_data"]
            res["users_data"] = sync_res["users_data"]
        else:
            res["domains_data"] = load_domains_workbook_data(file_path)
        res["success"] = True
        return res
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to save batch domain edits: {str(e)}")

@app.post("/api/domains-sheet/delete-row")
def delete_domains_row_endpoint(payload: Dict[str, Any]):
    sheet_name = payload.get("sheet_name", "Sheet1")
    row_index = payload.get("row_index")
    file_path = payload.get("file_path")
    excel_path = payload.get("excel_path")
    users_path = payload.get("users_path")

    if row_index is None:
        raise HTTPException(status_code=400, detail="row_index is required")

    try:
        res = delete_domains_row(sheet_name, int(row_index), file_path)
        domains_data = load_domains_workbook_data(file_path)
        excel_data = load_excel_workbook_data(excel_path)
        users_data = load_users_workbook_data(users_path)
        return {
            **res,
            "success": True,
            "domains_data": domains_data,
            "excel_data": excel_data,
            "users_data": users_data
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to delete domain row: {str(e)}")

@app.post("/api/domains-sheet/reload")
def reload_domains_sheet_endpoint(payload: Dict[str, Any] = None):
    file_path = payload.get("file_path") if payload else None
    try:
        data = load_domains_workbook_data(file_path)
        return {"status": "reloaded", "data": data}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to reload Domains Excel file: {str(e)}")

@app.get("/api/domains-sheet/export")
def export_domains_file_endpoint(file_path: Optional[str] = None):
    path = get_resolved_domains_path(file_path)
    if not path.exists():
        raise HTTPException(status_code=404, detail="Domains Excel file not found")
    return FileResponse(
        path=str(path),
        filename=path.name,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    )

@app.post("/api/domains-sheet/assign-server")
def assign_domain_to_server_endpoint(payload: Dict[str, Any]):
    """Assign or transfer a domain to a server in Domains_Details_Main_Demo.xlsx."""
    sheet_name = payload.get("sheet_name", "Sheet1")
    row_index = payload.get("row_index")
    domain_name = payload.get("domain", "")
    server_name = payload.get("server_name", "")
    file_path = payload.get("file_path")
    excel_path = payload.get("excel_path")
    users_path = payload.get("users_path")

    if row_index is None and not domain_name:
        raise HTTPException(status_code=400, detail="Either row_index or domain is required")

    try:
        # If row_index is not provided, look it up
        if row_index is None:
            data = load_domains_workbook_data(file_path)
            for d in data.get("all_domains", []):
                if d.get("domain", "").lower() == domain_name.lower():
                    row_index = d.get("row_index")
                    sheet_name = d.get("sheet_name", sheet_name)
                    break
        
        if row_index is None:
            raise HTTPException(status_code=404, detail=f"Domain '{domain_name}' not found in Excel workbook")

        # Column 7 is "Where used"
        res = update_domains_cell(sheet_name, int(row_index), 7, server_name, file_path)

        # Move domain and users across Server Sheet, Domains Sheet, and Users Sheet
        mig_res = update_all_sheets_after_domain_move(
            domains=[domain_name],
            new_server_name=server_name,
            excel_path=excel_path,
            domains_path=file_path,
            users_path=users_path,
        )

        return {
            "success": True,
            "status": "success",
            "message": f"Assigned domain to {server_name}",
            "row_index": row_index,
            "server_name": server_name,
            "cell_result": res,
            "migration": mig_res,
            "excel_data": mig_res.get("excel_data"),
            "domains_data": mig_res.get("domains_data"),
            "users_data": mig_res.get("users_data"),
        }
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to assign domain to server: {str(e)}")

# ==============================================================================
# Users Sheet Endpoints (Server_Users_Details_Main_Demo.xlsx)
# ==============================================================================

@app.get("/api/users-sheet/data")
def get_users_sheet_data(file_path: Optional[str] = None, custom_path: Optional[str] = None):
    try:
        target_file = file_path or custom_path
        data = load_users_workbook_data(target_file)
        return data
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to load Users Excel file: {str(e)}")

@app.post("/api/users-sheet/save-cell")
def save_users_cell_endpoint(payload: Dict[str, Any], file_path: Optional[str] = None, custom_path: Optional[str] = None):
    sheet_name = payload.get("sheet_name", "SMTP Users")
    row = payload.get("row")
    col = payload.get("col")
    value = payload.get("value")
    target_file = file_path or custom_path or payload.get("file_path") or payload.get("custom_path")

    if row is None or col is None:
        raise HTTPException(status_code=400, detail="row and col are required")

    try:
        res = save_users_sheet_cell(sheet_name, int(row), int(col), value, target_file)
        return res
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to save user cell: {str(e)}")

@app.post("/api/users-sheet/save-batch")
@app.post("/api/users-sheet/update-batch")
def save_users_batch_endpoint(payload: Dict[str, Any], file_path: Optional[str] = None, custom_path: Optional[str] = None):
    edits = payload.get("edits") or payload.get("updates") or []
    target_file = file_path or custom_path or payload.get("file_path") or payload.get("custom_path")
    excel_path = payload.get("excel_path")
    domains_path = payload.get("domains_path")

    if not isinstance(edits, list):
        raise HTTPException(status_code=400, detail="edits must be a list")

    try:
        res = save_users_batch_cells(edits, target_file)
        is_isolated_temp = bool(
            target_file
            and Path(str(target_file)).resolve() != Path(DEFAULT_USERS_PATH).resolve()
            and not excel_path
            and not domains_path
        )
        if not is_isolated_temp:
            sync_res = sync_users_batch_edits(
                edits=edits,
                excel_path=excel_path,
                domains_path=domains_path,
                users_path=target_file,
            )
            res["excel_data"] = sync_res["excel_data"]
            res["domains_data"] = sync_res["domains_data"]
            res["users_data"] = sync_res["users_data"]
        else:
            res["users_data"] = load_users_workbook_data(target_file)
        res["success"] = True
        return res
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to save batch user edits: {str(e)}")

@app.post("/api/users-sheet/add-row")
def add_users_row_endpoint(payload: Dict[str, Any], file_path: Optional[str] = None, custom_path: Optional[str] = None):
    sheet_name = payload.get("sheet_name", "SMTP Users")
    row_data = payload.get("row_data") or {}
    target_file = file_path or custom_path or payload.get("file_path") or payload.get("custom_path")
    excel_path = payload.get("excel_path")
    domains_path = payload.get("domains_path")

    try:
        res = add_users_sheet_row(sheet_name, row_data, target_file)
        is_isolated_temp = bool(
            target_file
            and Path(str(target_file)).resolve() != Path(DEFAULT_USERS_PATH).resolve()
            and not excel_path
            and not domains_path
        )
        if not is_isolated_temp:
            sync_res = sync_all_sheets_after_user_add(
                sheet_name=sheet_name,
                row_data=row_data,
                excel_path=excel_path,
                domains_path=domains_path,
                users_path=target_file,
            )
            res["excel_data"] = sync_res["excel_data"]
            res["domains_data"] = sync_res["domains_data"]
            res["users_data"] = sync_res["users_data"]
        else:
            res["users_data"] = load_users_workbook_data(target_file)
        res["success"] = True
        return res
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to add user row: {str(e)}")

@app.post("/api/users-sheet/edit-row")
def edit_users_row_endpoint(payload: Dict[str, Any], file_path: Optional[str] = None, custom_path: Optional[str] = None):
    sheet_name = payload.get("sheet_name", "SMTP Users")
    row_index = payload.get("row_index")
    updated_fields = payload.get("updated_fields") or payload.get("row_data") or {}
    target_file = file_path or custom_path or payload.get("file_path") or payload.get("custom_path")
    excel_path = payload.get("excel_path")
    domains_path = payload.get("domains_path")

    if row_index is None:
        raise HTTPException(status_code=400, detail="row_index is required")

    try:
        # Load existing row data before editing to detect diff
        users_data_before = load_users_workbook_data(target_file)
        old_row_data = {}
        target_rows = users_data_before.get("sheets", {}).get(sheet_name, {}).get("rows", [])
        for r in target_rows:
            if r.get("row_index") == int(row_index):
                old_row_data = r
                break

        res = edit_users_sheet_row(sheet_name, int(row_index), updated_fields, target_file)
        is_isolated_temp = bool(
            target_file
            and Path(str(target_file)).resolve() != Path(DEFAULT_USERS_PATH).resolve()
            and not excel_path
            and not domains_path
        )
        if not is_isolated_temp:
            sync_res = sync_all_sheets_after_user_edit(
                sheet_name=sheet_name,
                row_index=int(row_index),
                old_row_data=old_row_data,
                updated_fields=updated_fields,
                excel_path=excel_path,
                domains_path=domains_path,
                users_path=target_file,
            )
            res["excel_data"] = sync_res["excel_data"]
            res["domains_data"] = sync_res["domains_data"]
            res["users_data"] = sync_res["users_data"]
        else:
            res["users_data"] = load_users_workbook_data(target_file)
        res["success"] = True
        return res
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to edit user row: {str(e)}")

@app.post("/api/users-sheet/delete-row")
def delete_users_row_endpoint(payload: Dict[str, Any], file_path: Optional[str] = None, custom_path: Optional[str] = None):
    sheet_name = payload.get("sheet_name", "SMTP Users")
    row_index = payload.get("row_index")
    target_file = file_path or custom_path or payload.get("file_path") or payload.get("custom_path")
    excel_path = payload.get("excel_path")
    domains_path = payload.get("domains_path")

    if row_index is None:
        raise HTTPException(status_code=400, detail="row_index is required")

    try:
        users_data_before = load_users_workbook_data(target_file)
        target_rows = users_data_before.get("sheets", {}).get(sheet_name, {}).get("rows", [])
        user_email = ""
        server_name = ""
        for r in target_rows:
            if r.get("row_index") == int(row_index):
                user_email = r.get("user") or ""
                server_name = r.get("server_name") or ""
                break

        res = delete_users_sheet_row(sheet_name, int(row_index), target_file)
        is_isolated_temp = bool(
            target_file
            and Path(str(target_file)).resolve() != Path(DEFAULT_USERS_PATH).resolve()
            and not excel_path
            and not domains_path
        )
        if not is_isolated_temp:
            sync_res = sync_all_sheets_after_user_delete(
                sheet_name=sheet_name,
                deleted_email=user_email,
                server_name=server_name,
                excel_path=excel_path,
                domains_path=domains_path,
                users_path=target_file,
            )
            res["excel_data"] = sync_res["excel_data"]
            res["domains_data"] = sync_res["domains_data"]
            res["users_data"] = sync_res["users_data"]
        else:
            res["users_data"] = load_users_workbook_data(target_file)
        res["success"] = True
        return res
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to delete user row: {str(e)}")

@app.post("/api/users-sheet/reload")
def reload_users_sheet_endpoint(payload: Dict[str, Any] = None, file_path: Optional[str] = None, custom_path: Optional[str] = None):
    target_file = file_path or custom_path or (payload.get("file_path") if payload else None) or (payload.get("custom_path") if payload else None)
    try:
        data = load_users_workbook_data(target_file)
        return {"status": "reloaded", "data": data}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to reload Users Excel file: {str(e)}")

@app.get("/api/users-sheet/export")
def export_users_file_endpoint(file_path: Optional[str] = None):
    path = get_resolved_users_path(file_path)
    if not path.exists():
        raise HTTPException(status_code=404, detail="Users Excel file not found")
    return FileResponse(
        path=str(path),
        filename=path.name,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    )

# ==============================================================================
# SMTP Automation Endpoints
# ==============================================================================

@app.post("/api/smtp-automation/add-domain")
async def smtp_automation_add_domain(payload: Dict[str, Any]):
    server_ip = str(payload.get("server_ip") or "").strip()
    ssh_username = str(payload.get("ssh_username") or "").strip()
    ssh_password = str(payload.get("ssh_password") or "")
    domain = str(payload.get("domain") or "").strip()
    ssh_port = int(payload.get("ssh_port") or 22)
    dkim_selector = str(payload.get("dkim_selector") or "s2025").strip() or "s2025"
    server_name = str(payload.get("server_name") or "").strip()
    provider = str(payload.get("provider") or "").strip()
    sync_sheets = payload.get("sync_sheets", True)

    if not all((server_ip, ssh_username, ssh_password, domain)):
        raise HTTPException(status_code=400, detail="Server IP, SSH username, SSH password, and domain are required.")

    try:
        res = await asyncio.to_thread(
            provision_domain_on_server,
            server_ip=server_ip,
            username=ssh_username,
            password=ssh_password,
            domain=domain,
            ssh_port=ssh_port,
            dkim_selector=dkim_selector,
        )
        if sync_sheets:
            await asyncio.to_thread(
                ensure_domain_in_sheets,
                domain=domain,
                server_name=server_name,
                provider=provider,
                server_ip=server_ip,
            )
        dns_block = await asyncio.to_thread(
            fetch_domain_dns_records,
            server_ip=server_ip,
            username=ssh_username,
            password=ssh_password,
            domain=domain,
            ssh_port=ssh_port,
            dkim_selector=dkim_selector,
            helo_hostname=str(payload.get("helo_hostname") or ""),
        )
        return {
            "success": True,
            "domain": res["domain"],
            "added_on_server": res["added"],
            "synced_sheets": bool(sync_sheets),
            "dns": dns_block,
        }
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to add domain: {str(e)}")


@app.post("/api/smtp-automation/dns")
async def smtp_automation_dns(payload: Dict[str, Any]):
    server_ip = str(payload.get("server_ip") or "").strip()
    ssh_username = str(payload.get("ssh_username") or "").strip()
    ssh_password = str(payload.get("ssh_password") or "")
    domain = str(payload.get("domain") or "").strip()
    ssh_port = int(payload.get("ssh_port") or 22)
    dkim_selector = str(payload.get("dkim_selector") or "s2025").strip() or "s2025"
    helo_hostname = str(payload.get("helo_hostname") or "").strip()

    if not domain or not server_ip:
        raise HTTPException(status_code=400, detail="Server IP and domain are required.")

    try:
        dns_block = await asyncio.to_thread(
            fetch_domain_dns_records,
            server_ip=server_ip,
            username=ssh_username,
            password=ssh_password,
            domain=domain,
            ssh_port=ssh_port,
            dkim_selector=dkim_selector,
            helo_hostname=helo_hostname,
        )
        return {"success": True, "dns": dns_block}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to fetch DNS records: {str(e)}")


@app.post("/api/smtp-automation/create-accounts")
async def smtp_automation_create_accounts(payload: Dict[str, Any]):
    server_ip = str(payload.get("server_ip") or "").strip()
    ssh_username = str(payload.get("ssh_username") or "").strip()
    ssh_password = str(payload.get("ssh_password") or "")
    domain = str(payload.get("domain") or "").strip()
    names = payload.get("names") or []
    ssh_port = int(payload.get("ssh_port") or 22)
    password_length = int(payload.get("password_length") or 16)
    auto_provision_domain = bool(payload.get("auto_provision_domain", True))
    dkim_selector = str(payload.get("dkim_selector") or "s2025").strip() or "s2025"
    server_name = str(payload.get("server_name") or "").strip()
    provider = str(payload.get("provider") or "").strip()
    sync_sheets = bool(payload.get("sync_sheets", True))

    if isinstance(names, str):
        names = [line.strip() for line in names.replace(",", "\n").splitlines() if line.strip()]

    try:
        result = await asyncio.to_thread(
            create_email_accounts_batch,
            server_ip=server_ip,
            username=ssh_username,
            password=ssh_password,
            domain=domain,
            names=names,
            ssh_port=ssh_port,
            password_length=password_length,
            auto_provision_domain=auto_provision_domain,
            dkim_selector=dkim_selector,
            server_name=server_name,
            provider=provider,
            sync_sheets=sync_sheets,
        )
        if result.get("domain_was_added"):
            result["dns"] = await asyncio.to_thread(
                fetch_domain_dns_records,
                server_ip=server_ip,
                username=ssh_username,
                password=ssh_password,
                domain=domain,
                ssh_port=ssh_port,
                dkim_selector=dkim_selector,
            )
        return result
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"SMTP automation failed: {str(e)}")

# Static and UI routes
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")

@app.get("/", response_class=HTMLResponse)
def root_index():
    index_file = STATIC_DIR / "index.html"
    if index_file.exists():
        response = HTMLResponse(content=index_file.read_text(encoding="utf-8"))
        response.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
        response.headers["Pragma"] = "no-cache"
        response.headers["Expires"] = "0"
        return response
    return HTMLResponse(content="<h1>Mail Server Provisioner GUI</h1><p>UI loading...</p>")
