import os
import json
import datetime
from pathlib import Path
from typing import Dict, Any, Optional, List
import pymongo

MONGO_URI = os.environ.get("MONGODB_URI", "mongodb://127.0.0.1:27017")
DB_NAME = "mailserver_db"
COLLECTION_PROGRESS = "build_progress"

PHASE_METADATA = {
    # SMTP Server Phases (0..9)
    0: {"name": "Preflight & System Bootstrap", "step": 1, "step_name": "Step 1: Bootstrap & Network", "build_type": "smtp", "script_file": "/tmp/mailserver_phase_0.sh", "template": "phase_0_bootstrap.sh.j2"},
    1: {"name": "OpenDKIM Keys & Tables", "step": 2, "step_name": "Step 2: OpenDKIM Keys", "build_type": "smtp", "script_file": "/tmp/mailserver_phase_1.sh", "template": "phase_1_opendkim.sh.j2"},
    2: {"name": "Postfix Base Configuration", "step": 3, "step_name": "Step 3: Postfix Base", "build_type": "smtp", "script_file": "/tmp/mailserver_phase_2.sh", "template": "phase_2_postfix_base.sh.j2"},
    3: {"name": "Outbound Multi-IP Transports", "step": 3, "step_name": "Step 3.2: Multi-IP Transports", "build_type": "smtp", "script_file": "/tmp/mailserver_phase_3.sh", "template": "phase_3_transports.sh.j2"},
    4: {"name": "MariaDB Virtual Schemas & Users", "step": 4, "step_name": "Step 4: MariaDB Virtual Schemas", "build_type": "smtp", "script_file": "/tmp/mailserver_phase_4.sh", "template": "phase_4_mariadb.sh.j2"},
    5: {"name": "Dovecot LMTP & Virtual Mailboxes", "step": 5, "step_name": "Step 5: Dovecot LMTP", "build_type": "smtp", "script_file": "/tmp/mailserver_phase_5.sh", "template": "phase_5_dovecot.sh.j2"},
    6: {"name": "Postfix SQL Virtual Maps & SASL", "step": 5, "step_name": "Step 5.2: Postfix SQL Maps", "build_type": "smtp", "script_file": "/tmp/mailserver_phase_6.sh", "template": "phase_6_postfix_sql.sh.j2"},
    7: {"name": "Apache & Webmail (Rainloop)", "step": 6, "step_name": "Step 6: Webmail Setup", "build_type": "smtp", "script_file": "/tmp/mailserver_phase_7.sh", "template": "phase_7_rainloop.sh.j2"},
    8: {"name": "Certbot Multi-HELO SSL SNI", "step": 7, "step_name": "Step 7: Certbot SSL SNI", "build_type": "smtp", "script_file": "/tmp/mailserver_phase_8.sh", "template": "phase_8_certbot_sni.sh.j2"},
    9: {"name": "Service Restarts & Verification", "step": 8, "step_name": "Step 8: Verification & Restarts", "build_type": "smtp", "script_file": "/tmp/mailserver_phase_9.sh", "template": "phase_9_verify.sh.j2"},
    
    # Testing Server Phases (20..23, 12, 10, 11)
    20: {"name": "Testing Server Preflight & Bootstrap", "step": 1, "step_name": "Step 1: Base System", "build_type": "testing", "script_file": "/tmp/mailserver_phase_20.sh", "template": "testing_phase_0_bootstrap.sh.j2"},
    21: {"name": "Testing Server OpenDKIM Keys & Tables", "step": 2, "step_name": "Step 2: OpenDKIM Keys", "build_type": "testing", "script_file": "/tmp/mailserver_phase_21.sh", "template": "testing_phase_1_opendkim.sh.j2"},
    22: {"name": "Testing Server Postfix Base", "step": 3, "step_name": "Step 3: Postfix Mail", "build_type": "testing", "script_file": "/tmp/mailserver_phase_22.sh", "template": "testing_phase_2_postfix.sh.j2"},
    23: {"name": "Testing Server Outbound Transports", "step": 3, "step_name": "Step 3.2: Multi-IP Transports", "build_type": "testing", "script_file": "/tmp/mailserver_phase_23.sh", "template": "testing_phase_3_transports.sh.j2"},
    12: {"name": "Apache & Multi-HELO SSL SNI", "step": 5, "step_name": "Step 5: Apache & SSL SNI", "build_type": "testing", "script_file": "/tmp/mailserver_phase_12.sh", "template": "testing_phase_ssl.sh.j2"},
    10: {"name": "MongoDB 8.0 & Security Setup", "step": 6, "step_name": "Step 6: MongoDB 8.0", "build_type": "testing", "script_file": "/tmp/mailserver_phase_10.sh", "template": "testing_phase_1_mongodb.sh.j2"},
    11: {"name": "Python & Email Validation Setup", "step": 7, "step_name": "Step 7: Python Worker", "build_type": "testing", "script_file": "/tmp/mailserver_phase_11.sh", "template": "testing_phase_2_python_env.sh.j2"},
}

SMTP_PHASE_ORDER = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]
TESTING_PHASE_ORDER = [20, 21, 22, 23, 12, 10, 11]

CACHE_FILE = Path(__file__).parent.parent / "data" / "build_progress_cache.json"

_mongo_client = None
_in_memory_cache: Dict[str, Dict[str, Any]] = {}

def _init_local_cache():
    global _in_memory_cache
    try:
        CACHE_FILE.parent.mkdir(parents=True, exist_ok=True)
        if CACHE_FILE.exists():
            with open(CACHE_FILE, "r", encoding="utf-8") as f:
                _in_memory_cache = json.load(f)
    except Exception:
        _in_memory_cache = {}

_init_local_cache()

def _save_local_cache():
    try:
        CACHE_FILE.parent.mkdir(parents=True, exist_ok=True)
        with open(CACHE_FILE, "w", encoding="utf-8") as f:
            json.dump(_in_memory_cache, f, indent=2)
    except Exception:
        pass

def get_mongo_collection():
    global _mongo_client
    try:
        if _mongo_client is None:
            _mongo_client = pymongo.MongoClient(
                MONGO_URI,
                serverSelectionTimeoutMS=2000,
                connectTimeoutMS=2000
            )
            # Verify connection
            _mongo_client.admin.command('ping')
        db = _mongo_client[DB_NAME]
        coll = db[COLLECTION_PROGRESS]
        try:
            coll.create_index("profile_id", unique=True, background=True)
            coll.create_index("server_ip", background=True)
        except Exception:
            pass
        return coll
    except Exception:
        return None

def calculate_completion_percentage(build_type: str, completed_phases: List[int], status: str) -> int:
    if status == "completed":
        return 100
    if build_type == "testing":
        target = TESTING_PHASE_ORDER
    else:
        target = SMTP_PHASE_ORDER
    
    valid_completed = [p for p in completed_phases if p in target]
    if not valid_completed:
        return 0
    return min(100, max(0, round((len(valid_completed) / len(target)) * 100)))

def determine_build_type(phase_id: Optional[int] = None, profile_server_type: Optional[str] = None, current_type: Optional[str] = None) -> str:
    if current_type in ("smtp", "testing"):
        return current_type
    if profile_server_type and "testing" in profile_server_type.lower():
        return "testing"
    if phase_id is not None:
        if phase_id in TESTING_PHASE_ORDER:
            return "testing"
        if phase_id in SMTP_PHASE_ORDER:
            return "smtp"
    return "smtp"

def record_build_start(
    profile_id: str,
    server_host: str = "",
    domain_names: Optional[List[str]] = None,
    build_type: str = "smtp",
    server_name: str = "",
    profile_data: Optional[Dict[str, Any]] = None
) -> bool:
    now_str = datetime.datetime.now(datetime.timezone.utc).isoformat()
    clean_ip = (server_host or "").strip()
    
    doc = {
        "profile_id": profile_id,
        "server_ip": clean_ip,
        "server_host": clean_ip,
        "server_name": server_name or (profile_data.get("profile_name") if profile_data else "") or "Mail Server",
        "domain_names": domain_names or [],
        "build_type": build_type,
        "status": "in_progress",
        "current_phase": 20 if build_type == "testing" else 0,
        "last_phase": None,
        "last_step": "Starting deployment...",
        "completion_percentage": 0,
        "completed_phases": [],
        "failed_phase": None,
        "last_error": None,
        "profile_data": profile_data or {},
        "created_at": now_str,
        "updated_at": now_str,
        "phases": {}
    }

    # Save to local cache first
    existing = _in_memory_cache.get(profile_id, {})
    if existing:
        doc["completed_phases"] = existing.get("completed_phases", [])
        doc["phases"] = existing.get("phases", {})
        doc["completion_percentage"] = existing.get("completion_percentage", 0)
        doc["created_at"] = existing.get("created_at", now_str)
    _in_memory_cache[profile_id] = doc
    if clean_ip:
        _in_memory_cache[f"ip:{clean_ip}"] = doc
    _save_local_cache()

    coll = get_mongo_collection()
    if coll is not None:
        try:
            coll.update_one(
                {"profile_id": profile_id},
                {"$set": doc},
                upsert=True
            )
            return True
        except Exception:
            pass
    return True

def save_phase_progress(
    profile_id: str,
    phase_id: int,
    phase_title: str,
    step_index: int,
    status: str,
    exit_code: Optional[int] = None,
    error_message: Optional[str] = None,
    error_file: Optional[str] = None,
    log_snippet: Optional[str] = None,
    profile_data: Optional[Dict[str, Any]] = None,
    build_type: Optional[str] = None
) -> bool:
    now_str = datetime.datetime.now(datetime.timezone.utc).isoformat()
    meta = PHASE_METADATA.get(phase_id, {})
    effective_file = error_file or meta.get("script_file", f"/tmp/mailserver_phase_{phase_id}.sh")
    effective_template = meta.get("template", f"phase_{phase_id}.sh.j2")
    step_name = meta.get("step_name", f"Step {step_index}")
    b_type = build_type or meta.get("build_type", "smtp")

    phase_record = {
        "phase_id": phase_id,
        "title": phase_title or meta.get("name", f"Phase {phase_id}"),
        "step_index": step_index or meta.get("step", 1),
        "step_name": step_name,
        "status": status,
        "exit_code": exit_code,
        "error_message": error_message,
        "error_file": effective_file,
        "template": effective_template,
        "log_snippet": log_snippet,
        "updated_at": now_str
    }

    cached = _in_memory_cache.get(profile_id) or {}
    completed_phases = list(cached.get("completed_phases", []))
    phases_dict = dict(cached.get("phases", {}))
    phases_dict[str(phase_id)] = phase_record

    overall_status = "in_progress"
    failed_phase = cached.get("failed_phase")
    last_error = cached.get("last_error")

    if status == "success":
        if phase_id not in completed_phases:
            completed_phases.append(phase_id)
        failed_phase = None
        last_error = None
        if (b_type == "smtp" and phase_id == 9) or (b_type == "testing" and phase_id == 11):
            overall_status = "completed"
        else:
            overall_status = "in_progress"
    elif status == "failed":
        overall_status = "failed"
        failed_phase = phase_id
        last_error = {
            "phase_id": phase_id,
            "phase_title": phase_title or meta.get("name", f"Phase {phase_id}"),
            "step_index": step_index or meta.get("step", 1),
            "step_name": step_name,
            "error_message": error_message,
            "error_file": effective_file,
            "template": effective_template,
            "exit_code": exit_code,
            "log_snippet": log_snippet,
            "failed_at": now_str
        }

    completion_pct = calculate_completion_percentage(b_type, completed_phases, overall_status)

    server_host = ""
    if profile_data and profile_data.get("ssh_config"):
        server_host = profile_data["ssh_config"].get("host", "")
    elif cached.get("server_ip"):
        server_host = cached["server_ip"]

    server_name = ""
    if profile_data:
        server_name = profile_data.get("profile_name", "")
    elif cached.get("server_name"):
        server_name = cached["server_name"]

    updated_doc: Dict[str, Any] = {
        "profile_id": profile_id,
        "server_ip": server_host,
        "server_host": server_host,
        "server_name": server_name,
        "build_type": b_type,
        "status": overall_status,
        "current_phase": phase_id,
        "last_phase": phase_id,
        "last_step": step_name if status == "success" else f"Failed at {step_name}",
        "completion_percentage": completion_pct,
        "completed_phases": completed_phases,
        "failed_phase": failed_phase,
        "last_error": last_error,
        "phases": phases_dict,
        "updated_at": now_str
    }
    if profile_data:
        updated_doc["profile_data"] = profile_data
    elif "profile_data" in cached:
        updated_doc["profile_data"] = cached["profile_data"]

    _in_memory_cache[profile_id] = {**cached, **updated_doc}
    if server_host:
        _in_memory_cache[f"ip:{server_host}"] = _in_memory_cache[profile_id]
    _save_local_cache()

    coll = get_mongo_collection()
    if coll is not None:
        try:
            coll.update_one(
                {"profile_id": profile_id},
                {"$set": updated_doc},
                upsert=True
            )
            return True
        except Exception:
            pass
    return True

def save_server_build(
    profile_data: Dict[str, Any],
    build_type: str = "smtp",
    status: str = "completed",
    last_step: str = "Completed",
    last_phase: Optional[int] = None,
    completed_phases: Optional[List[int]] = None,
    completion_percentage: Optional[int] = None
) -> Dict[str, Any]:
    profile_id = profile_data.get("id") or ("prof-" + str(int(datetime.datetime.now().timestamp())))
    ssh_cfg = profile_data.get("ssh_config", {})
    server_ip = (ssh_cfg.get("host") or "").strip()
    server_name = profile_data.get("profile_name") or "Mail Server"
    domains = [d.get("domain", "") for d in profile_data.get("domains", []) if d.get("domain")]

    now_str = datetime.datetime.now(datetime.timezone.utc).isoformat()
    order = TESTING_PHASE_ORDER if build_type == "testing" else SMTP_PHASE_ORDER
    cached = _in_memory_cache.get(profile_id) or _in_memory_cache.get(f"ip:{server_ip}") or {}

    if completed_phases is not None:
        completed = list(completed_phases)
    elif status == "completed":
        completed = list(order)
    elif last_phase is not None and last_phase in order:
        idx = order.index(last_phase)
        completed = order[:idx + 1]
    else:
        completed = list(cached.get("completed_phases", []))

    pct = completion_percentage if completion_percentage is not None else calculate_completion_percentage(build_type, completed, status)

    doc = {
        "profile_id": profile_id,
        "server_ip": server_ip,
        "server_host": server_ip,
        "server_name": server_name,
        "domain_names": domains,
        "build_type": build_type,
        "status": status,
        "current_phase": last_phase or (11 if build_type == "testing" else 9),
        "last_phase": last_phase,
        "last_step": last_step,
        "completion_percentage": pct,
        "completed_phases": completed,
        "failed_phase": None if status == "completed" else cached.get("failed_phase"),
        "last_error": None if status == "completed" else cached.get("last_error"),
        "profile_data": profile_data,
        "phases": cached.get("phases", {}),
        "updated_at": now_str,
        "created_at": cached.get("created_at", now_str)
    }

    _in_memory_cache[profile_id] = doc
    if server_ip:
        _in_memory_cache[f"ip:{server_ip}"] = doc
    _save_local_cache()

    coll = get_mongo_collection()
    if coll is not None:
        try:
            coll.update_one(
                {"profile_id": profile_id},
                {"$set": doc},
                upsert=True
            )
        except Exception:
            pass

    return doc

def get_profile_progress(profile_id: str) -> Dict[str, Any]:
    coll = get_mongo_collection()
    doc = None
    if coll is not None:
        try:
            doc = coll.find_one({"profile_id": profile_id})
        except Exception:
            doc = None

    if not doc:
        doc = _in_memory_cache.get(profile_id)

    if not doc:
        return {
            "has_progress": False,
            "mongo_connected": coll is not None,
            "completed_phases": [],
            "failed_phase": None,
            "status": "idle",
            "can_resume": False,
            "next_phase_to_run": 0,
            "completion_percentage": 0,
            "last_step": "Not Started",
            "build_type": "smtp"
        }

    completed = sorted(doc.get("completed_phases", []))
    failed = doc.get("failed_phase")
    last_error = doc.get("last_error")
    status = doc.get("status", "idle")
    b_type = doc.get("build_type", "smtp")
    order = TESTING_PHASE_ORDER if b_type == "testing" else SMTP_PHASE_ORDER

    if failed is not None:
        next_phase = failed
        can_resume = True
    elif completed:
        uncompleted = [p for p in order if p not in completed]
        if uncompleted:
            next_phase = uncompleted[0]
            can_resume = True
        else:
            next_phase = order[-1]
            can_resume = False
    else:
        next_phase = order[0]
        can_resume = False

    pct = doc.get("completion_percentage")
    if pct is None:
        pct = calculate_completion_percentage(b_type, completed, status)

    last_step = doc.get("last_step")
    if not last_step:
        if status == "completed":
            last_step = "Completed"
        elif completed:
            last_phase_id = completed[-1]
            last_step = PHASE_METADATA.get(last_phase_id, {}).get("step_name", f"Phase {last_phase_id}")
        else:
            last_step = "Not Started"

    return {
        "has_progress": bool(completed or failed is not None or status in ("in_progress", "completed", "failed")),
        "mongo_connected": coll is not None,
        "profile_id": profile_id,
        "server_ip": doc.get("server_ip", doc.get("server_host", "")),
        "server_host": doc.get("server_host", ""),
        "server_name": doc.get("server_name", ""),
        "build_type": b_type,
        "status": status,
        "current_phase": doc.get("current_phase", order[0]),
        "completed_phases": completed,
        "failed_phase": failed,
        "last_error": last_error,
        "can_resume": can_resume,
        "next_phase_to_run": next_phase,
        "completion_percentage": pct,
        "last_step": last_step,
        "profile_data": doc.get("profile_data", {}),
        "phases": doc.get("phases", {}),
        "updated_at": doc.get("updated_at")
    }

def get_server_progress_by_ip(server_ip: str) -> Dict[str, Any]:
    if not server_ip:
        return {"has_progress": False}

    clean_ip = server_ip.strip()
    coll = get_mongo_collection()
    doc = None
    if coll is not None:
        try:
            doc = coll.find_one({"$or": [{"server_ip": clean_ip}, {"server_host": clean_ip}]})
        except Exception:
            doc = None

    if not doc:
        doc = _in_memory_cache.get(f"ip:{clean_ip}")
        if not doc:
            for v in _in_memory_cache.values():
                if isinstance(v, dict) and (v.get("server_ip") == clean_ip or v.get("server_host") == clean_ip):
                    doc = v
                    break

    if doc and doc.get("profile_id"):
        return get_profile_progress(doc["profile_id"])

    return {
        "has_progress": False,
        "server_ip": clean_ip,
        "status": "idle",
        "completion_percentage": 0,
        "can_resume": False,
        "last_step": "Not Started"
    }

def get_all_servers_progress_summary() -> Dict[str, Dict[str, Any]]:
    """
    Returns a dictionary mapping server_ip (and profile_id) to summary:
    {
       "192.0.2.86": {
          "completion_percentage": 100,
          "status": "completed",
          "last_step": "Finished",
          "build_type": "smtp",
          "can_resume": False,
          "profile_id": "prof-123"
       }
    }
    """
    summary: Dict[str, Dict[str, Any]] = {}
    docs = []

    coll = get_mongo_collection()
    if coll is not None:
        try:
            docs = list(coll.find({}))
        except Exception:
            docs = []

    if not docs:
        docs = [v for k, v in _in_memory_cache.items() if isinstance(v, dict) and not k.startswith("ip:")]

    for doc in docs:
        prof_id = doc.get("profile_id")
        ip = doc.get("server_ip") or doc.get("server_host") or ""
        b_type = doc.get("build_type", "smtp")
        completed = doc.get("completed_phases", [])
        status = doc.get("status", "idle")
        pct = doc.get("completion_percentage")
        if pct is None:
            pct = calculate_completion_percentage(b_type, completed, status)
        
        last_step = doc.get("last_step") or ("Completed" if status == "completed" else "In Progress")
        can_resume = status in ("in_progress", "failed", "paused") and pct < 100

        item = {
            "profile_id": prof_id,
            "server_ip": ip,
            "server_name": doc.get("server_name", ""),
            "build_type": b_type,
            "status": status,
            "completion_percentage": pct,
            "last_step": last_step,
            "can_resume": can_resume,
            "updated_at": doc.get("updated_at")
        }

        if prof_id:
            summary[prof_id] = item
        if ip:
            summary[ip] = item

    return summary

def list_all_server_builds() -> List[Dict[str, Any]]:
    coll = get_mongo_collection()
    docs = []
    if coll is not None:
        try:
            docs = list(coll.find({}, {"_id": 0}))
        except Exception:
            docs = []

    if not docs:
        docs = [v for k, v in _in_memory_cache.items() if isinstance(v, dict) and not k.startswith("ip:")]

    return docs

def reset_profile_progress(profile_id: str) -> bool:
    if profile_id in _in_memory_cache:
        ip = _in_memory_cache[profile_id].get("server_ip")
        del _in_memory_cache[profile_id]
        if ip and f"ip:{ip}" in _in_memory_cache:
            del _in_memory_cache[f"ip:{ip}"]
        _save_local_cache()

    coll = get_mongo_collection()
    if coll is not None:
        try:
            coll.delete_one({"profile_id": profile_id})
            return True
        except Exception:
            return False
    return True
