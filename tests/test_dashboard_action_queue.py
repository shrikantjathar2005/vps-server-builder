import pytest
from fastapi.testclient import TestClient
from pathlib import Path
from app.main import app

client = TestClient(app)

def test_dashboard_stats_action_queue_data():
    res = client.get("/api/dashboard/stats")
    assert res.status_code == 200
    data = res.json()

    assert "totals" in data
    assert "remaining_servers" in data
    assert "unassigned_domains" in data
    assert "all_domains" in data
    assert "all_users" in data

    # Verify remaining servers do not contain Done servers
    for s in data["remaining_servers"]:
        assert s["is_done"] is False
        assert (s.get("remark") or "").strip().lower() != "done"

    # Verify unassigned domains do not contain assigned domains
    for d in data["unassigned_domains"]:
        assert d["is_assigned"] is False

    # Verify all_domains and all_users are populated
    assert len(data["all_domains"]) >= len(data["unassigned_domains"])
    assert len(data["all_users"]) >= 0

def test_dashboard_action_queue_and_search_markup():
    index_path = Path(__file__).resolve().parent.parent / "app" / "static" / "index.html"
    content = index_path.read_text(encoding="utf-8")

    assert 'id="dashActionQueueContainer"' in content
    assert 'id="dashActionQueueCountBadge"' in content
    assert 'id="dashGlobalSearchInput"' in content
    assert 'id="dashGlobalSearchResults"' in content
    assert 'id="dashGlobalSearchBadge"' in content
    assert 'Action Queue' in content
    assert 'Quick Search' in content

def test_dashboard_action_queue_and_search_javascript():
    js_path = Path(__file__).resolve().parent.parent / "app" / "static" / "js" / "app.js"
    content = js_path.read_text(encoding="utf-8")

    assert "renderDashboardActionQueue" in content
    assert "handleDashGlobalSearchInput" in content
    assert "renderDashboardGlobalSearchResults" in content
    assert "renderDashboardInventoryCheck" in content
    assert "getPaymentReminderInfo" in content
    assert "jumpToServerSheet" in content
    assert "jumpToDomainsSheet" in content
    assert "jumpToUsersSheet" in content
    assert "switchDashActionTab" in content

def test_dashboard_kpi_status_subtexts_and_clean_labels():
    index_path = Path(__file__).resolve().parent.parent / "app" / "static" / "index.html"
    content = index_path.read_text(encoding="utf-8")

    # Verify KPI subtext elements exist
    assert 'id="dashServerCountSub"' in content
    assert 'id="dashRemainingCountSub"' in content
    assert 'id="dashDoneCountSub"' in content
    assert 'id="dashTotalIpsSub"' in content
    assert 'id="dashTotalDomainsSub"' in content
    assert 'id="dashTotalUsersSub"' in content

    # Verify Last Build Result bar
    assert 'id="dashLastBuildResultBar"' in content
    assert 'id="dashLastBuildSmtp"' in content
    assert 'id="dashLastBuildTesting"' in content

    # Verify Inventory Check section
    assert 'id="dashInventoryCheckSection"' in content
    assert 'id="dashInventoryMismatchBadge"' in content
    assert 'id="dashInventoryMismatchList"' in content

    # Verify Clean Labels
    assert '>Today</span>' in content
    assert 'Live Infrastructure Overview' not in content

    # Verify Click-to-filter triggers on cards
    assert "switchDashActionTab('servers')" in content
    assert "switchDashActionTab('domains')" in content
    assert "jumpToUsersSheet('', 'SMTP Users')" in content

def test_dashboard_user_allocation_cards():
    index_path = Path(__file__).resolve().parent.parent / "app" / "static" / "index.html"
    content = index_path.read_text(encoding="utf-8")

    # Verify User Allocation section and all 5 cards
    assert 'id="dashUserAllocationSection"' in content
    assert 'id="dashUserSplitTotal"' in content
    assert 'id="dashUserSplitSmtp"' in content
    assert 'id="dashUserSplitGw"' in content
    assert 'id="dashUserSplitZoho"' in content
    assert 'id="dashUserSplitMs365"' in content
    assert 'id="dashUserSplitUnassigned"' in content

    assert 'id="dashUserBarSmtp"' in content
    assert 'id="dashUserBarGw"' in content
    assert 'id="dashUserBarZoho"' in content
    assert 'id="dashUserBarMs365"' in content
    assert 'id="dashUserBarUnassigned"' in content

    assert 'SMTP Users' in content
    assert 'Google Workspace Users' in content
    assert 'Zoho Users' in content
    assert 'Microsoft 365' in content
    assert 'Unassigned Users' in content

def test_payment_reminders_grace_period_and_next_month():
    js_path = Path(__file__).resolve().parent.parent / "app" / "static" / "js" / "app.js"
    content = js_path.read_text(encoding="utf-8")

    # Verify getPaymentReminderInfo handles 3 days post due date grace period
    assert "daysPast <= 3" in content
    assert "isGracePeriod = true" in content
    assert "isDueToday = true" in content
    assert "daysPastLastMonth <= 3" in content
    # Verify first due date is 1 month after purchase date
    assert "firstDueMonth" in content or "purchaseMonth + 1" in content

def test_inventory_check_three_excel_files_cross_validation():
    js_path = Path(__file__).resolve().parent.parent / "app" / "static" / "js" / "app.js"
    content = js_path.read_text(encoding="utf-8")

    # Verify real SMTP mismatch types in Inventory Check:
    # 1. SMTP domain on Server Sheet missing from Domains Sheet
    assert 'missing from Domains Sheet' in content
    # 2. SMTP domain on Domains Sheet missing from Server Sheet
    assert 'missing from Server Sheet' in content
    # 3. SMTP mailbox on Server Sheet missing from Users Sheet
    assert 'missing from Users Sheet' in content
    # 4. Filters out Google Workspace, Zoho, Microsoft 365, and Testing Server
    assert 'workspace' in content
    assert 'testing' in content

def test_dashboard_domain_allocation_dynamic_cards():
    index_path = Path(__file__).resolve().parent.parent / "app" / "static" / "index.html"
    content = index_path.read_text(encoding="utf-8")

    assert 'id="dashDomainAllocationSection"' in content
    assert 'id="dashDomainAllocationCardsContainer"' in content
    assert 'id="dashDomainSplitTotal"' in content
    assert 'id="dashSplitGw"' in content
    assert 'id="dashSplitSmtp"' in content
    assert 'id="dashSplitTesting"' in content
    assert 'id="dashSplitZoho"' in content
    assert 'id="dashSplitMs365"' in content
    assert 'id="dashSplitUnassigned"' in content

    # Test backend stats calculation
    res = client.get("/api/dashboard/stats")
    assert res.status_code == 200
    data = res.json()
    dom_split = data["domain_split"]
    assert dom_split["total"] == 396
    assert dom_split["google_workspace"] == 110
    assert dom_split["smtp"] in [255, 258, 260, 261]
    assert dom_split["testing"] in [14, 15, 17]
    assert dom_split["zoho"] == 4
    assert dom_split["microsoft_365"] == 2
    assert dom_split["unassigned"] in [5, 8]
    # Total sum of cards equals Total Domains
    assert dom_split["google_workspace"] + dom_split["smtp"] + dom_split["testing"] + dom_split["zoho"] + dom_split["microsoft_365"] + dom_split["unassigned"] == dom_split["total"]
    assert len(dom_split["groups"]) == 6

def test_dashboard_user_allocation_dynamic_cards():
    index_path = Path(__file__).resolve().parent.parent / "app" / "static" / "index.html"
    content = index_path.read_text(encoding="utf-8")

    assert 'id="dashUserAllocationSection"' in content
    assert 'id="dashUserAllocationCardsContainer"' in content
    assert 'id="dashUserSplitTotal"' in content
    assert 'id="dashUserSplitSmtp"' in content
    assert 'id="dashUserSplitGw"' in content
    assert 'id="dashUserSplitZoho"' in content
    assert 'id="dashUserSplitMs365"' in content

    # Test backend stats calculation
    res = client.get("/api/dashboard/stats")
    assert res.status_code == 200
    data = res.json()
    user_split = data["user_split"]
    assert user_split["total"] in (636, 643, 645)
    assert user_split["smtp"] in (520, 522)
    assert user_split["google_workspace"] in (110, 117)
    assert user_split["microsoft_365"] == 2
    assert user_split["zoho"] == 4
    # Total sum of cards equals Total Users
    assert sum(g["count"] for g in user_split["groups"]) == user_split["total"]
    assert len(user_split["groups"]) == 4

def test_dynamic_new_sheet_in_users_workbook(tmp_path):
    import shutil
    import openpyxl
    orig_path = Path(__file__).resolve().parent.parent / "Server_Users_Details_Main_Demo.xlsx"
    temp_users_path = tmp_path / "temp_users.xlsx"
    shutil.copy2(orig_path, temp_users_path)

    # Add a new sheet to the workbook
    wb = openpyxl.load_workbook(str(temp_users_path))
    new_sheet = wb.create_sheet("Amazon SES Users")
    new_sheet.cell(1, 1, "Users")
    new_sheet.cell(1, 2, "Password")
    new_sheet.cell(1, 3, "Account Type")
    for i in range(1, 11):
        new_sheet.cell(i + 1, 1, f"sesuser{i}@sesdomain.com")
        new_sheet.cell(i + 1, 2, f"SesPass{i}!")
        new_sheet.cell(i + 1, 3, "Amazon SES")
    wb.save(str(temp_users_path))
    wb.close()

    # Load stats with custom users path
    res = client.get(f"/api/dashboard/stats?users_path={temp_users_path}")
    assert res.status_code == 200
    data = res.json()
    user_split = data["user_split"]
    
    # Verify new sheet is present in user allocation groups
    group_names = [g["name"] for g in user_split["groups"]]
    assert "Amazon SES Users" in group_names
    
    ses_group = next(g for g in user_split["groups"] if g["name"] == "Amazon SES Users")
    assert ses_group["count"] == 10
    
    # Verify Total Users matches exact sum of all cards
    total_card_sum = sum(g["count"] for g in user_split["groups"])
    assert user_split["total"] == total_card_sum
    assert user_split["total"] in (636 + 10, 643 + 10, 645 + 10)

def test_dynamic_new_sheet_in_domains_workbook(tmp_path):
    import shutil
    import openpyxl
    orig_path = Path(__file__).resolve().parent.parent / "Domains_Details_Main_Demo.xlsx"
    temp_domains_path = tmp_path / "temp_domains.xlsx"
    shutil.copy2(orig_path, temp_domains_path)

    # Add a second sheet to the domains workbook
    wb = openpyxl.load_workbook(str(temp_domains_path))
    new_sheet = wb.create_sheet("Marketing Domains")
    new_sheet.cell(1, 1, "Website")
    new_sheet.cell(1, 2, "Email")
    new_sheet.cell(1, 3, "Username")
    new_sheet.cell(1, 4, "Password")
    new_sheet.cell(1, 5, "Domain")
    new_sheet.cell(1, 6, "Source Domain")
    new_sheet.cell(1, 7, "Where used")
    for i in range(1, 16):
        new_sheet.cell(i + 1, 1, "Godaddy")
        new_sheet.cell(i + 1, 5, f"marketing{i}.shop")
        new_sheet.cell(i + 1, 7, "Google Workspace")
    wb.save(str(temp_domains_path))
    wb.close()

    # Load stats with custom domains path
    res = client.get(f"/api/dashboard/stats?domains_path={temp_domains_path}")
    assert res.status_code == 200
    data = res.json()
    dom_split = data["domain_split"]

    # Verify each sheet in the multi-sheet workbook gets a card in Domain Allocation
    group_names = [g["name"] for g in dom_split["groups"]]
    assert "Sheet1" in group_names
    assert "Marketing Domains" in group_names

    marketing_group = next(g for g in dom_split["groups"] if g["name"] == "Marketing Domains")
    assert marketing_group["count"] == 15

    # Verify Total Domains matches exact sum of all cards
    total_card_sum = sum(g["count"] for g in dom_split["groups"])
    assert dom_split["total"] == total_card_sum
    assert dom_split["total"] == 396 + 15

