import pytest
from pathlib import Path

def test_theme_toggle_removed_from_header_in_index_html():
    index_path = Path(__file__).resolve().parent.parent / "app" / "static" / "index.html"
    content = index_path.read_text(encoding="utf-8")

    # Verify theme toggle button is removed from header
    assert 'id="btnThemeToggle"' not in content
    assert 'id="themeToggleIcon"' not in content
    assert 'id="themeToggleLabel"' not in content

    # Verify dark mode initialization
    assert 'document.documentElement.classList.add(\'dark\')' in content or 'document.documentElement.classList.add("dark")' in content

def test_theme_javascript_in_app_js():
    js_path = Path(__file__).resolve().parent.parent / "app" / "static" / "js" / "app.js"
    content = js_path.read_text(encoding="utf-8")

    # Verify theme functions exist and initialize dark mode
    assert "function initTheme()" in content
    assert "function applyTheme(" in content
    assert "function toggleTheme()" in content

    # Verify DOMContentLoaded call and window exports
    assert "initTheme();" in content
    assert "window.initTheme = initTheme;" in content
    assert "window.applyTheme = applyTheme;" in content
    assert "window.toggleTheme = toggleTheme;" in content

def test_dark_inventory_theme_styles():
    css_path = Path(__file__).resolve().parent.parent / "app" / "static" / "css" / "style.css"
    content = css_path.read_text(encoding="utf-8")

    # Verify the black canvas, charcoal panels and blue primary actions
    assert "linear-gradient" in content
    assert "--canvas: #000;" in content
    assert "--surface: #121212;" in content
    assert "--blue: #0073d1;" in content

    # Verify dark cards, sidebar, header, and panels
    assert "#appSidebar" in content
    assert "#mainAppHeader" in content
    assert ".bg-dark-950" in content
    assert ".bg-dark-900" in content
    assert ".text-slate-100" in content
    assert "table" in content
    assert "input" in content
    assert "#dashGlobalSearchResults" in content
    assert ".due.urgent" in content
    assert ".warning" in content
    assert ".healthy" in content

def test_font_configuration_inter():
    index_path = Path(__file__).resolve().parent.parent / "app" / "static" / "index.html"
    index_content = index_path.read_text(encoding="utf-8")
    assert "/static/fonts/inter.woff2" in index_content
    assert '"Inter"' in index_content

    css_path = Path(__file__).resolve().parent.parent / "app" / "static" / "css" / "style.css"
    css_content = css_path.read_text(encoding="utf-8")
    for font in ("inter", "jetbrains-mono"):
        assert f"/static/fonts/{font}.woff2" in css_content
        assert (css_path.parent.parent / "fonts" / f"{font}.woff2").is_file()
    assert "'Inter'" in css_content



def test_header_and_sidebar_divider_alignment():
    index_path = Path(__file__).resolve().parent.parent / "app" / "static" / "index.html"
    index_content = index_path.read_text(encoding="utf-8")
    assert 'id="sidebarHeaderBranding"' in index_content
    assert 'id="mainAppHeader"' in index_content

    css_path = Path(__file__).resolve().parent.parent / "app" / "static" / "css" / "style.css"
    css_content = css_path.read_text(encoding="utf-8")
    assert "#sidebarHeaderBranding" in css_content
    assert "#mainAppHeader" in css_content
    for element in ("mainAppHeader", "sidebarHeaderBranding"):
        markup = index_content.split(f'id="{element}"')[1].split(">")[0]
        assert "h-[64px]" in markup

def test_sidebar_brand_block_layout_and_logo():
    logo_file = Path(__file__).resolve().parent.parent / "app" / "static" / "img" / "Logo.jpg"
    assert logo_file.exists()
    assert logo_file.stat().st_size > 0

    index_path = Path(__file__).resolve().parent.parent / "app" / "static" / "index.html"
    index_content = index_path.read_text(encoding="utf-8")
    assert "ig-story-ring" in index_content
    assert 'href="/static/img/Logo.jpg"' in index_content

    # Verify no cyan glow on logo container
    branding_section = index_content.split('<div id="sidebarHeaderBranding"')[1].split('<nav')[0]
    assert 'shadow-cyan' not in branding_section

    # Verify text is beside logo horizontally
    assert 'VPS Server Builder' in branding_section
    assert 'Demo Tech' in branding_section
    assert 'id="sidebarLogoContainer"' in branding_section
    assert '<svg' in branding_section
    assert 'flex items-center' in branding_section



def test_sidebar_badges_removed_and_clean_item_names():
    index_path = Path(__file__).resolve().parent.parent / "app" / "static" / "index.html"
    content = index_path.read_text(encoding="utf-8")

    # Verify that all 6 required items exist cleanly in sidebar
    assert 'data-view="dashboard"' in content
    assert 'data-view="smtp-server"' in content
    assert 'data-view="testing-server"' in content
    assert 'data-view="server-sheet"' in content
    assert 'data-view="domains-sheet"' in content
    assert 'data-view="users-sheet"' in content

    # Verify no extra badge spans (like >Build<, >Test<, >Sheet<, >Domains<, >Users< inside nav buttons)
    nav_section = content.split('<nav')[1].split('</nav>')[0]
    # Check that badge tags were removed from nav items
    assert '>Build</span>' not in nav_section
    assert '>Test</span>' not in nav_section
    assert '>Sheet</span>' not in nav_section
    assert '>Domains</span>' not in nav_section
    assert '>Users</span>' not in nav_section

def test_sidebar_navigation_and_views():
    index_path = Path(__file__).resolve().parent.parent / "app" / "static" / "index.html"
    index_content = index_path.read_text(encoding="utf-8")

    # Verify all 6 view containers exist in index.html
    assert 'id="viewDashboard"' in index_content
    assert 'id="viewSmtpServer"' in index_content
    assert 'id="viewTestingServer"' in index_content
    assert 'id="viewServerSheet"' in index_content
    assert 'id="viewDomainsSheet"' in index_content
    assert 'id="viewUsersSheet"' in index_content

    # Verify toggle button in main header
    assert 'id="btnOpenSidebar"' in index_content
    js = (index_path.parent / "js/app.js").read_text(encoding="utf-8")
    assert 'btnOpen.addEventListener("click", toggleSidebar)' in js

def test_sidebar_bottom_collapse_button():
    index_path = Path(__file__).resolve().parent.parent / "app" / "static" / "index.html"
    index_content = index_path.read_text(encoding="utf-8")

    # Verify Engine Active box is removed
    assert "Engine Active" not in index_content
    assert "sidebarBottomStatus" not in index_content

    # Verify collapse button exists at the bottom
    assert 'id="sidebarBottomContainer"' in index_content
    assert 'id="btnToggleSidebarCollapse"' in index_content
    assert 'id="sidebarCollapseIcon"' in index_content
    assert 'id="sidebarCollapseLabel"' in index_content
    assert 'toggleSidebarCollapse()' in index_content

    # Verify JS implementation in app.js
    js_path = Path(__file__).resolve().parent.parent / "app" / "static" / "js" / "app.js"
    js_content = js_path.read_text(encoding="utf-8")
    assert "function initSidebarCollapse()" in js_content
    assert "function applySidebarCollapse(" in js_content
    assert "function toggleSidebarCollapse()" in js_content
    assert 'localStorage.getItem("vps_sidebar_collapsed")' in js_content
    assert 'localStorage.setItem("vps_sidebar_collapsed"' in js_content
    assert "initSidebarCollapse();" in js_content
    assert "window.toggleSidebarCollapse = toggleSidebarCollapse;" in js_content

    # Verify CSS in style.css
    css_path = Path(__file__).resolve().parent.parent / "app" / "static" / "css" / "style.css"
    css_content = css_path.read_text(encoding="utf-8")
    assert "#appSidebar.collapsed" in css_content
    assert "width: 72px" in css_content
    assert "#btnToggleSidebarCollapse" in css_content

def test_payment_reminder_banner_grid_layout():
    index_path = Path(__file__).resolve().parent.parent / "app" / "static" / "index.html"
    index_content = index_path.read_text(encoding="utf-8")

    # Verify banner markup in index.html
    assert 'id="paymentReminderBanner"' in index_content
    assert 'id="paymentReminderMessage"' in index_content

    # Verify JS implementation in app.js
    js_path = Path(__file__).resolve().parent.parent / "app" / "static" / "js" / "app.js"
    js_content = js_path.read_text(encoding="utf-8")
    assert "function updatePaymentReminderBanner()" in js_content
    assert "payment-reminder-grid" in js_content
    assert "DUE TODAY" in js_content
    assert "Payment is" in js_content
    assert "due today" in js_content

    # Verify CSS in style.css
    css_path = Path(__file__).resolve().parent.parent / "app" / "static" / "css" / "style.css"
    css_content = css_path.read_text(encoding="utf-8")
    assert "#paymentReminderBanner" in css_content
    assert ".payment-reminder-grid" in css_content
    assert "repeat(auto-fit,minmax(min(280px,100%),1fr))" in css_content

def test_dashboard_layout_reorganization_and_theme_visibility():
    index_path = Path(__file__).resolve().parent.parent / "app" / "static" / "index.html"
    index_content = index_path.read_text(encoding="utf-8")

    # 1. Verify Server List panel is removed from Dashboard
    assert 'id="dashServerListSection"' not in index_content
    assert 'id="dashServerTableBody"' not in index_content

    # 2. Verify Domain Allocation & User Allocation are placed above Action Queue & Quick Search
    pos_domain = index_content.find('id="dashDomainAllocationSection"')
    pos_user = index_content.find('id="dashUserAllocationSection"')
    pos_action = index_content.find('id="dashActionQueueSection"')
    pos_search = index_content.find('id="dashGlobalSearchInput"')
    pos_payment = index_content.find('id="dashPaymentReminderSection"')

    assert pos_domain != -1
    assert pos_user != -1
    assert pos_action != -1
    assert pos_search != -1
    assert pos_payment != -1

    assert pos_domain < pos_action
    assert pos_user < pos_action
    assert pos_domain < pos_search
    assert pos_user < pos_search
    assert pos_payment < pos_action < pos_search
    assert pos_search < index_content.index('id="dashActionQueueContainer"')
    assert 'id="dashInventoryCheckSection"' in index_content
    assert 'id="dashDomainFill"' in index_content
    assert 'id="dashUserFill"' in index_content

    js_content = (index_path.parent / "js/app.js").read_text(encoding="utf-8")
    assert "renderDashboardPaymentReminders(servers)" in js_content
    assert "reminder.isGracePeriod" in js_content
    assert "reminder.diffDays <= 7" in js_content
    assert "renderDashboardGlobalSearchResults(dashGlobalSearchQuery)" in js_content
    assert "renderDashboardActionQueue()" in js_content

    css_content = (index_path.parent / "css/style.css").read_text(encoding="utf-8")
    assert ".overview-pair" in css_content
    assert ".queue-header" in css_content
    assert ".overview-list" in css_content
    assert ".allocation" in css_content


def test_top_bar_button_row_removed_from_header():
    index_path = Path(__file__).resolve().parent.parent / "app" / "static" / "index.html"
    content = index_path.read_text(encoding="utf-8")

    # Verify header tag content does not contain the top-bar button row
    header_section = content.split('<header id="mainAppHeader"')[1].split('</header>')[0]
    assert 'id="profileSelect"' not in header_section
    assert 'id="btnImportCsv"' not in header_section
    assert 'id="btnSaveProfile"' not in header_section
    assert 'id="btnDownloadZip"' not in header_section
    assert 'id="btnResetAllFields"' not in header_section
    assert 'id="toggleExpertMode"' not in header_section
    assert 'id="expertModeLabel"' not in header_section
    assert 'Expert View' not in header_section
    assert 'Import CSV' not in header_section
    assert 'Download ZIP' not in header_section

    # Verify page title remains in header
    assert 'id="currentViewTitle"' in header_section
    assert 'id="currentViewSubtitle"' in header_section

    # Verify top search bar is removed from header
    assert 'id="topBarGlobalSearch"' not in header_section
    assert 'topbar-search-input' not in header_section

    # Verify individual sheet search boxes remain present
    assert 'id="dashGlobalSearchInput"' in content
    assert 'id="excelSearchInput"' in content
    assert 'id="domainsSearchInput"' in content
    assert 'id="usersSearchInput"' in content


def test_sheet_toolbars_and_workbook_details():
    index_path = Path(__file__).resolve().parent.parent / "app" / "static" / "index.html"
    content = index_path.read_text(encoding="utf-8")

    # 1. Server Sheet
    server_sheet_section = content.split('<div id="viewServerSheet"')[1].split('<!-- Unsaved Changes')[0]
    assert 'id="btnReloadExcelSheet"' in server_sheet_section
    assert 'Refresh from Disk' in server_sheet_section
    assert 'Save to Excel' not in server_sheet_section
    assert 'Import File' not in server_sheet_section
    assert 'Add Row' not in server_sheet_section
    assert 'Download Excel' not in server_sheet_section
    assert 'id="excelFileBadge"' in server_sheet_section
    assert 'id="excelLastModifiedBadge"' in server_sheet_section

    # 2. Domains Sheet
    domains_sheet_section = content.split('<div id="viewDomainsSheet"')[1].split('<!-- Unsaved Changes')[0]
    assert 'id="btnReloadDomainsSheet"' in domains_sheet_section
    assert 'Refresh from Disk' in domains_sheet_section
    assert 'Save to Excel' not in domains_sheet_section
    assert 'Import File' not in domains_sheet_section
    assert 'id="domainsFileBadge"' in domains_sheet_section
    assert 'id="domainsLastModifiedBadge"' in domains_sheet_section

    # 3. Users Sheet
    users_sheet_section = content.split('<div id="viewUsersSheet"')[1].split('<!-- Unsaved Changes')[0]
    assert 'id="btnReloadUsersSheet"' in users_sheet_section
    assert 'Refresh from Disk' in users_sheet_section
    assert 'Save to Excel' not in users_sheet_section
    assert 'openAddUserModal()' in users_sheet_section
    assert 'downloadUsersExcelFile()' in users_sheet_section
    assert 'Download Excel' not in users_sheet_section
    assert 'id="usersActiveFileNameBadge"' in users_sheet_section
    assert 'id="usersLastModifiedBadge"' in users_sheet_section
    assert 'id="usersLastSyncTime"' in users_sheet_section

    # Verify Last modified is under title and file badge on all sheets
    # On Server Sheet:
    assert server_sheet_section.index('id="excelFileBadge"') < server_sheet_section.index('id="excelLastModifiedBadge"')
    # On Domains Sheet:
    assert domains_sheet_section.index('id="domainsFileBadge"') < domains_sheet_section.index('id="domainsLastModifiedBadge"')
    # On Users Sheet:
    assert users_sheet_section.index('id="usersActiveFileNameBadge"') < users_sheet_section.index('id="usersLastModifiedBadge"')

def test_top_bar_bell_notifications():
    index_path = Path(__file__).resolve().parent.parent / "app" / "static" / "index.html"
    index_content = index_path.read_text(encoding="utf-8")

    # 1. Markup checks
    assert 'id="btnTopBarNotifications"' in index_content
    assert 'id="topBarNotificationBadge"' in index_content
    assert 'id="topBarNotificationPopover"' in index_content
    assert 'id="popoverNotificationCountBadge"' in index_content
    assert 'id="topBarNotificationList"' in index_content
    assert 'toggleTopBarNotifications(event)' in index_content
    assert 'closeTopBarNotifications()' in index_content

    # 2. JS Implementation checks
    js_path = Path(__file__).resolve().parent.parent / "app" / "static" / "js" / "app.js"
    js_content = js_path.read_text(encoding="utf-8")

    assert "function getTopBarNotificationData()" in js_content
    assert "function updateTopBarNotificationCount()" in js_content
    assert "function toggleTopBarNotifications(" in js_content
    assert "function closeTopBarNotifications()" in js_content
    assert "function renderTopBarNotificationPopover()" in js_content

    assert "window.getTopBarNotificationData = getTopBarNotificationData;" in js_content
    assert "window.updateTopBarNotificationCount = updateTopBarNotificationCount;" in js_content
    assert "window.toggleTopBarNotifications = toggleTopBarNotifications;" in js_content
    assert "window.renderTopBarNotificationPopover = renderTopBarNotificationPopover;" in js_content

    # Check notification count calculation logic covers due today, due soon (3 days), and inventory mismatches
    assert "dueToday" in js_content
    assert "dueSoon" in js_content
    assert "mismatches" in js_content
    assert "totalCount" in js_content
    assert "isDueToday" in js_content
    assert "isThreeDaysAway" in js_content
    assert "smtp_domain_missing_from_domains_sheet" in js_content
    assert "smtp_domain_missing_from_server_sheet" in js_content
    assert "smtp_mailbox_missing_from_users_sheet" in js_content

    # Check clicking actions
    assert "jumpToServerDetails" in js_content
    assert "jumpToDomainsSheet" in js_content
    assert "jumpToServerSheet" in js_content
    assert "jumpToUsersSheet" in js_content

    # 3. CSS checks
    css_path = Path(__file__).resolve().parent.parent / "app" / "static" / "css" / "style.css"
    css_content = css_path.read_text(encoding="utf-8")
    assert "#topBarNotificationPopover" in css_content
    assert "#topBarNotificationBadge" in css_content


def test_users_sheet_top_cards_layout():
    """Verify Users Sheet top KPI cards have 5 equal cards on one row with full labels and filter chips below."""
    index_path = Path(__file__).resolve().parent.parent / "app" / "static" / "index.html"
    index_content = index_path.read_text(encoding="utf-8")

    js_path = Path(__file__).resolve().parent.parent / "app" / "static" / "js" / "app.js"
    js_content = js_path.read_text(encoding="utf-8")

    css_path = Path(__file__).resolve().parent.parent / "app" / "static" / "css" / "style.css"
    css_content = css_path.read_text(encoding="utf-8")

    # 1. 5-card grid structure
    assert 'id="usersKpiCardsContainer"' in index_content
    cards_section = index_content.split('id="usersKpiCardsContainer"')[1].split('id="usersSheetTabsContainer"')[0]

    # 2. All 5 cards present with IDs and full labels
    assert 'id="usersTotalUsersCount"' in cards_section
    assert 'id="usersSmtpCount"' in cards_section
    assert 'id="usersGwCount"' in cards_section
    assert 'id="usersMs365Count"' in cards_section
    assert 'id="usersZohoCount"' in cards_section

    assert 'Total Mailboxes' in cards_section
    assert '>SMTP<' in cards_section
    assert 'Google Workspace' in cards_section
    assert 'Microsoft 365' in cards_section
    assert '>Zoho<' in cards_section

    # 3. Filter chips container is below the cards container
    cards_pos = index_content.index('id="usersKpiCardsContainer"')
    chips_pos = index_content.index('id="usersSheetTabsContainer"')
    assert cards_pos < chips_pos

    # 4. JS updates all 5 counts
    assert 'elMs365.textContent = sum.microsoft_365_users' in js_content
    assert 'usersTotalUsersCount' in js_content
    assert 'usersSmtpCount' in js_content
    assert 'usersGwCount' in js_content
    assert 'usersZohoCount' in js_content

    # 5. Shared inventory metrics layout
    assert '.sheet-metrics' in css_content


def test_top_bar_rd_avatar_removed():
    """Verify the green RD avatar badge is removed from the shared top header."""
    root = Path(__file__).resolve().parent.parent
    index_content = (root / "app" / "static" / "index.html").read_text(encoding="utf-8")
    css_content = (root / "app" / "static" / "css" / "style.css").read_text(encoding="utf-8")

    header_section = index_content.split('<header id="mainAppHeader"')[1].split('</header>')[0]
    assert 'topbar-avatar-badge' not in header_section
    assert '>RD<' not in header_section.replace(" ", "").replace("\n", "")
    assert 'topbar-avatar-badge' not in css_content
    assert 'id="btnTopBarNotifications"' in header_section




