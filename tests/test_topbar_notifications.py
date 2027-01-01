import pytest
from pathlib import Path
from fastapi.testclient import TestClient
from app.main import app

client = TestClient(app)

def test_topbar_notifications_static_guard_and_wiring():
    html_content = Path("app/static/index.html").read_text(encoding="utf-8")
    js_content = Path("app/static/js/app.js").read_text(encoding="utf-8")

    # 1. Verification of functions in app.js
    assert "function areNotificationSheetsReady()" in js_content
    assert "async function ensureNotificationDataLoaded" in js_content
    assert "window.refreshTopBarNotifications" in js_content
    assert "window.ensureNotificationDataLoaded" in js_content

    # 2. Check that mismatches are guarded by areNotificationSheetsReady
    assert "areSheetsReady && servers.length > 0 && domains.length > 0" in js_content or (
        "if (areSheetsReady" in js_content and "smtpServerDomainsList" in js_content
    )

    # 3. Check that updateTopBarNotificationCount guards premature counts
    assert "if (!areReady) {" in js_content
    assert "badge.classList.add(\"hidden\")" in js_content

    # 4. Check that renderTopBarNotificationPopover shows loading state when not ready
    assert "Loading Notifications..." in js_content
    assert "Reading Server Sheet and Domains Sheet" in js_content

    # 5. Check index.html refresh wiring
    assert "refreshTopBarNotifications" in html_content

def test_dashboard_stats_endpoint_provides_all_sheets_data():
    res = client.get("/api/dashboard/stats")
    assert res.status_code == 200
    data = res.json()
    assert "servers" in data
    assert "all_domains" in data
    assert "all_users" in data
    assert len(data["servers"]) > 0
    assert len(data["all_domains"]) > 0

def test_cross_sheet_real_mismatch_count_not_779():
    from app.services.excel_sheet_service import load_excel_workbook_data
    from app.services.domains_sheet_service import load_domains_workbook_data

    srv_data = load_excel_workbook_data()
    dom_data = load_domains_workbook_data()

    registered = {str(d.get("domain") or "").lower().strip() for d in dom_data["all_domains"] if d.get("domain")}
    assert len(registered) > 0

    # Collect SMTP server domains as in app.js
    smtp_srv_domains = set()
    for s in srv_data["all_servers"]:
        stype = str(s.get("server_type") or s.get("sheet_name") or "").lower()
        if "smtp" in stype:
            if s.get("domain"):
                smtp_srv_domains.add(str(s["domain"]).lower().strip())
            for d in (s.get("all_domains") or []):
                if d:
                    smtp_srv_domains.add(str(d).lower().strip())
            for r in (s.get("records") or []):
                rdom = r.get("domain") or r.get("effective_domain")
                if rdom:
                    smtp_srv_domains.add(str(rdom).lower().strip())

    missing_m1 = [d for d in smtp_srv_domains if d and d not in registered]
    # M1 count must be 0 or near 0 when Domains Sheet is loaded, NEVER 779!
    assert len(missing_m1) < 10
    assert len(missing_m1) == 0
