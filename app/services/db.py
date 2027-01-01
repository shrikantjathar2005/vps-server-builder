import sqlite3
import json
import os
import datetime
from pathlib import Path
from typing import List, Optional, Dict, Any
from ..models.profile import BuildProfile, IPEntry, DomainEntry, SSHConfig, ServerDefaults

DB_PATH = Path(__file__).parent.parent.parent / "mailserver_profiles.db"

def get_db_connection() -> sqlite3.Connection:
    conn = sqlite3.connect(str(DB_PATH))
    conn.row_factory = sqlite3.Row
    return conn

def init_db():
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS profiles (
            id TEXT PRIMARY KEY,
            profile_name TEXT NOT NULL,
            data TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
    """)
    conn.commit()

    # Check if empty, insert default seed profile
    cursor.execute("SELECT COUNT(*) as count FROM profiles")
    row = cursor.fetchone()
    if row and row["count"] == 0:
        seed_profile = create_default_seed_profile()
        save_profile(seed_profile)
    conn.close()

def create_default_seed_profile() -> BuildProfile:
    """Creates a clean blank initial profile without hardcoded values."""
    return BuildProfile(
        id="default-profile",
        profile_name="New Mail Server Profile",
        ssh_config=SSHConfig(
            host="",
            port=22,
            username="",
            auth_type="password",
            password=""
        ),
        server_defaults=ServerDefaults(
            default_hostname="",
            default_domain="",
            dkim_selector="s2025",
            db_name="mailserver",
            db_user="mailadmin",
            db_password="",
            db_root_password="",
            certbot_admin_email="",
            enable_rainloop=True
        ),
        ips=[],
        domains=[]
    )

def list_profiles() -> List[Dict[str, Any]]:
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT id, profile_name, created_at, updated_at FROM profiles ORDER BY updated_at DESC")
    rows = cursor.fetchall()
    conn.close()
    return [dict(r) for r in rows]

def get_profile_by_id(profile_id: str) -> Optional[BuildProfile]:
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT data FROM profiles WHERE id = ?", (profile_id,))
    row = cursor.fetchone()
    conn.close()
    if not row:
        return None
    try:
        data_dict = json.loads(row["data"])
        return BuildProfile(**data_dict)
    except Exception:
        return None

def save_profile(profile: BuildProfile) -> BuildProfile:
    conn = get_db_connection()
    cursor = conn.cursor()
    now_str = datetime.datetime.now(datetime.timezone.utc).isoformat()
    
    # Check if exists
    cursor.execute("SELECT id FROM profiles WHERE id = ?", (profile.id,))
    existing = cursor.fetchone()
    data_json = profile.model_dump_json()

    if existing:
        cursor.execute(
            "UPDATE profiles SET profile_name = ?, data = ?, updated_at = ? WHERE id = ?",
            (profile.profile_name, data_json, now_str, profile.id)
        )
    else:
        cursor.execute(
            "INSERT INTO profiles (id, profile_name, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
            (profile.id, profile.profile_name, data_json, now_str, now_str)
        )
    conn.commit()
    conn.close()
    return profile

def delete_profile_by_id(profile_id: str) -> bool:
    conn = get_db_connection()
    cursor = conn.cursor()
    cursor.execute("DELETE FROM profiles WHERE id = ?", (profile_id,))
    affected = cursor.rowcount
    conn.commit()
    conn.close()
    return affected > 0
