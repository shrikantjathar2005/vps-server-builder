import re
from pathlib import Path

def test_scroll_functions_present_in_app_js():
    """Verify that scrollToBuildCapacitySection and scrollToLiveLogSection are properly implemented in app.js."""
    app_js_path = Path("app/static/js/app.js")
    assert app_js_path.exists()
    content = app_js_path.read_text(encoding="utf-8")

    # 1. Helper functions exist
    assert "function scrollToBuildCapacitySection(" in content
    assert "function scrollToLiveLogSection(" in content

    # 2. scrollToBuildCapacitySection targets capacity sections
    assert "smtpCapacitySection" in content
    assert "testingCapacitySection" in content

    # 3. prefillBuildFormFromServer calls scrollToBuildCapacitySection
    assert "scrollToBuildCapacitySection(true)" in content
    assert "scrollToBuildCapacitySection(false)" in content

    # 4. Continue functions call scrollToLiveLogSection
    assert "scrollToLiveLogSection(false)" in content
    assert "scrollToLiveLogSection(true)" in content

def test_html_sections_have_expected_capacity_ids():
    """Verify that index.html contains the expected section IDs for capacity and live logs."""
    index_html_path = Path("app/static/index.html")
    assert index_html_path.exists()
    content = index_html_path.read_text(encoding="utf-8")

    assert 'id="smtpCapacitySection"' in content
    assert 'id="testingCapacitySection"' in content
    assert 'id="sectionInstallation"' in content
    assert 'id="sectionTestingInstallation"' in content
