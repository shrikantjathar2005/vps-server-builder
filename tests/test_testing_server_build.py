import pytest
from app.models.profile import BuildProfile, ServerDefaults, SSHConfig, IPEntry, DomainEntry, MailboxEntry
from app.services.template_engine import render_phase_script, build_template_context

def test_profile_mongo_defaults():
    defaults = ServerDefaults()
    assert defaults.mongo_admin_user == "DemoAdmin"
    assert defaults.mongo_admin_password == "DemoOnlyChangeMe"

def test_render_testing_phase_10_mongodb():
    profile = BuildProfile(
        profile_name="Testing Server Test",
        ssh_config=SSHConfig(host="192.0.2.219", username="ubuntu", auth_type="password", password="sshSecretPassword"),
        server_defaults=ServerDefaults(
            mongo_admin_user="DemoAdmin",
            mongo_admin_password="DemoOnlyChangeMe"
        ),
        ips=[
            IPEntry(ip="192.0.2.219", helo_hostname="server.example.org")
        ],
        domains=[
            DomainEntry(
                domain="example.org",
                assigned_ip="192.0.2.219",
                mailboxes=[
                    MailboxEntry(email="user1@example.org", password="UserSecret1!")
                ]
            )
        ]
    )

    script = render_phase_script(10, profile)

    # 1. MongoDB 8.0 on Ubuntu 24.04 noble verification
    assert "https://www.mongodb.org/static/pgp/server-8.0.asc" in script
    assert "/usr/share/keyrings/mongodb-server-8.0.gpg" in script
    assert "noble/mongodb-org/8.0 multiverse" in script
    assert "/etc/apt/sources.list.d/mongodb-org-8.0.list" in script
    assert "apt-get install -y mongodb-org" in script
    assert "systemctl enable mongod" in script
    assert "systemctl start mongod" in script

    # 2. MongoDB admin user DemoAdmin with provided password
    assert "DemoAdmin" in script
    assert "DemoOnlyChangeMe" in script
    assert "userAdminAnyDatabase" in script
    assert "readWriteAnyDatabase" in script

    # 3. Config modifications for bindIp and security.authorization
    assert "bindIp: 0.0.0.0" in script
    assert "authorization: enabled" in script
    assert "systemctl restart mongod" in script

    # 4. Firewalld open TCP port 27017 permanently
    assert "firewall-cmd --zone=public --add-port=27017/tcp --permanent" in script
    assert "firewall-cmd --reload" in script

    # 5. MongoDB Compass Connection URI
    ctx = build_template_context(profile)
    assert ctx["mongo_compass_url"] == "mongodb://DemoAdmin:DemoOnlyChangeMe.255.45.219:27017/admin?authSource=admin&readPreference=primary&appname=MongoDB%20Compass&directConnection=true&ssl=false"

def test_render_testing_phase_11_python_env():
    profile = BuildProfile(
        profile_name="Testing Server Test",
        ssh_config=SSHConfig(host="192.0.2.219", username="ubuntu", auth_type="password", password="sshSecretPassword"),
        server_defaults=ServerDefaults(
            mongo_admin_user="DemoAdmin",
            mongo_admin_password="DemoOnlyChangeMe"
        ),
        ips=[
            IPEntry(ip="192.0.2.219", helo_hostname="server.example.org")
        ],
        domains=[
            DomainEntry(domain="example.org", assigned_ip="192.0.2.219")
        ]
    )

    script = render_phase_script(11, profile)

    # 1. Packages
    assert "python3" in script
    assert "python3-pip" in script
    assert "python3-pymongo" in script
    assert "python3-dnspython" in script
    assert "screen" in script

    # 2. Directory and script
    assert "/home/ubuntu/emailValidation" in script
    assert "/home/ubuntu/emailValidation/script.py" in script
    assert "chown -R ubuntu:ubuntu /home/ubuntu/emailValidation" in script
    assert "chmod -R 777 /home/ubuntu/emailValidation" in script

def test_testing_server_excludes_unnecessary_smtp_phases():
    profile = BuildProfile(
        profile_name="Testing Server Test",
        ssh_config=SSHConfig(host="192.0.2.219", username="ubuntu", auth_type="password", password="sshSecretPassword"),
        server_defaults=ServerDefaults(
            mongo_admin_user="DemoAdmin",
            mongo_admin_password="DemoOnlyChangeMe"
        ),
        ips=[IPEntry(ip="192.0.2.219", helo_hostname="server.example.org")],
        domains=[DomainEntry(domain="example.org", assigned_ip="192.0.2.219")]
    )

    p10 = render_phase_script(10, profile)
    p11 = render_phase_script(11, profile)

    for script in (p10, p11):
        assert "mariadb-server" not in script
        assert "CREATE DATABASE" not in script
        assert "dovecot-imapd" not in script
        assert "rainloop" not in script
        assert "certbot" not in script

def test_testing_server_api_execute_phase():
    from fastapi.testclient import TestClient
    from app.main import app
    client = TestClient(app)

    profile_dict = {
        "id": "test-mongo-profile",
        "profile_name": "Test Mongo Profile",
        "ssh_config": {
            "host": "192.0.2.219",
            "username": "ubuntu",
            "auth_type": "password",
            "password": "sshSecretPassword"
        },
        "server_defaults": {
            "mongo_admin_user": "DemoAdmin",
            "mongo_admin_password": "DemoOnlyChangeMe"
        },
        "ips": [{"ip": "192.0.2.219", "helo_hostname": "server.example.org"}],
        "domains": [{"domain": "example.org", "assigned_ip": "192.0.2.219"}]
    }

    # Execute phase 10 via SSE endpoint
    res10 = client.post("/api/ssh/execute-phase", json={"phase_id": 10, "profile": profile_dict})
    assert res10.status_code == 200
    assert "text/event-stream" in res10.headers["content-type"]

    # Execute phase 12 via SSE endpoint
    res12 = client.post("/api/ssh/execute-phase", json={"phase_id": 12, "profile": profile_dict})
    assert res12.status_code == 200
    assert "text/event-stream" in res12.headers["content-type"]

    # Clean up test mock progress to prevent side-effects on real server IP
    from app.services.mongo_progress import reset_profile_progress, get_mongo_collection, CACHE_FILE
    import json
    reset_profile_progress("test-mongo-profile")
    coll = get_mongo_collection()
    if coll is not None:
        try:
            coll.delete_many({"profile_id": "test-mongo-profile"})
        except Exception:
            pass
    if CACHE_FILE.exists():
        try:
            with open(CACHE_FILE, "r") as f:
                d = json.load(f)
            d.pop("test-mongo-profile", None)
            d.pop("ip:192.0.2.219", None)
            with open(CACHE_FILE, "w") as f:
                json.dump(d, f, indent=2)
        except Exception:
            pass

def test_render_testing_phase_12_ssl():
    profile = BuildProfile(
        profile_name="Testing Server Test",
        ssh_config=SSHConfig(host="192.0.2.219", username="ubuntu", auth_type="password", password="sshSecretPassword"),
        server_defaults=ServerDefaults(
            default_hostname="server.example.org",
            mongo_admin_user="DemoAdmin",
            mongo_admin_password="DemoOnlyChangeMe"
        ),
        ips=[
            IPEntry(ip="192.0.2.219", helo_hostname="server.example.org"),
            IPEntry(ip="192.0.2.220", helo_hostname="server2.example.org")
        ],
        domains=[
            DomainEntry(domain="example.org", assigned_ip="192.0.2.219")
        ]
    )

    script = render_phase_script(12, profile)

    # 1. Packages (Apache, Certbot, Postfix, OpenDKIM, OpenSSL, ACL - NO Dovecot, NO MariaDB)
    assert "apt-get install -y apache2 postfix opendkim openssl certbot acl" in script
    assert "dovecot" not in script.lower()
    assert "mariadb" not in script.lower()

    # 2. Host inventory (dynamic, not hardcoded sample runbook hostnames)
    assert '"server.example.org"' in script
    assert '"server2.example.org"' in script
    assert "example.org" not in script

    # 3. Certbot webroot loop & single-host retry
    assert "certbot certonly --webroot -w /var/www/html -d" in script
    assert "--agree-tos" in script

    # 4. ACL permissions (for postfix user)
    assert "setfacl -m g:postfix:rx /etc/letsencrypt /etc/letsencrypt/live /etc/letsencrypt/archive" in script

    # 5. Combined postfix.pem
    assert "cat '$d/privkey.pem' '$d/fullchain.pem' > '$d/postfix.pem'" in script
    assert "chmod 0640 \"$d/postfix.pem\"" in script

    # 6. Postfix SNI map & main.cf
    assert "/etc/postfix/tls_server_sni.map" in script
    assert "server.example.org /etc/letsencrypt/live/server.example.org/postfix.pem" in script
    assert "server2.example.org /etc/letsencrypt/live/server2.example.org/postfix.pem" in script
    assert "postmap /etc/postfix/tls_server_sni.map" in script
    assert 'postconf -e "smtpd_tls_cert_file = /etc/letsencrypt/live/' in script
    assert 'postconf -e "tls_server_sni_maps = texthash:/etc/postfix/tls_server_sni.map"' in script
    assert 'postconf -e "smtpd_use_tls = yes"' in script

    # 7. Renewal hooks (postfix deploy hooks)
    assert "/etc/letsencrypt/renewal-hooks/deploy/10-postfix-perms" in script
    assert "/etc/letsencrypt/renewal-hooks/deploy/20-postfix-sni-pems" in script

    # 8. Readability tests for postfix user
    assert "sudo -u postfix test -r" in script
    assert "privkey.pem" in script
    assert "fullchain.pem" in script
    assert "Certificate readability tests passed with OK" in script

    # 9. OpenSSL / SNI verification commands (non-fatal)
    assert "sudo -u postfix openssl pkey -in \"/etc/letsencrypt/live/$host/postfix.pem\" -noout -check" in script
    assert "sudo -u postfix openssl x509 -in \"/etc/letsencrypt/live/$host/postfix.pem\" -noout -subject -issuer" in script
    assert "openssl s_client -starttls smtp -connect \"$host:587\" -servername \"$host\"" in script
    assert "openssl s_client -connect \"$host:465\" -servername \"$host\"" in script
    assert "openssl s_client -connect \"$host:993\" -servername \"$host\"" in script
    assert "postmap -q \"$host\" texthash:/etc/postfix/tls_server_sni.map" in script

def test_render_testing_phases_20_to_23():
    profile = BuildProfile(
        profile_name="Testing Server Test",
        ssh_config=SSHConfig(host="192.0.2.219", username="ubuntu", auth_type="password", password="sshSecretPassword"),
        server_defaults=ServerDefaults(
            default_hostname="server.example.org",
            default_domain="example.org",
            mongo_admin_user="DemoAdmin",
            mongo_admin_password="DemoOnlyChangeMe"
        ),
        ips=[
            IPEntry(ip="192.0.2.219", helo_hostname="server.example.org")
        ],
        domains=[
            DomainEntry(domain="example.org", assigned_ip="192.0.2.219")
        ]
    )

    # Phase 20: Bootstrap (Exact SMTP Phase 0 equivalent)
    p20 = render_phase_script(20, profile)
    assert "apt-get install -y --no-install-recommends" in p20
    assert "net-tools firewalld vim unzip curl gnupg2 ca-certificates lsof rsyslog acl openssl" in p20
    assert "firewall-cmd" in p20
    assert "server.example.org" in p20

    # Phase 21: OpenDKIM (Exact SMTP Phase 1 equivalent)
    p21 = render_phase_script(21, profile)
    assert "apt-get install -y opendkim opendkim-tools" in p21
    assert "=== DKIM_KEY_START:example.org ===" in p21
    assert "/etc/opendkim/KeyTable" in p21
    assert "/etc/opendkim/SigningTable" in p21
    assert "/etc/opendkim/TrustedHosts" in p21

    # Phase 22: Postfix Base (Exact SMTP Phase 2 equivalent)
    p22 = render_phase_script(22, profile)
    assert "apt-get install -y postfix mailutils" in p22
    assert "debconf-set-selections" in p22
    assert "myhostname = server.example.org" in p22

    # Phase 23: Transports (Exact SMTP Phase 3 equivalent)
    p23 = render_phase_script(23, profile)
    assert "/etc/postfix/sender_transport" in p23
    assert "@example.org smtp-ip1:" in p23

def test_testing_server_clear_all_button_and_logic():
    from pathlib import Path
    html_content = Path("app/static/index.html").read_text(encoding="utf-8")
    js_content = Path("app/static/js/app.js").read_text(encoding="utf-8")

    # 1. Clear All button attributes in index.html
    assert 'id="btnTestingResetStep1"' in html_content
    assert 'onclick="resetTestingFields()"' in html_content

    # 2. Wire-up in initApp & initTestingServerListeners
    assert 'const btnTestingResetStep1 = document.getElementById("btnTestingResetStep1");' in js_content
    assert 'btnTestingResetStep1.addEventListener("click"' in js_content

    # 3. resetTestingFields implementation clears all 5 fields requested and creates empty profile
    assert "function resetTestingFields" in js_content
    assert "createNewEmptyProfile();" in js_content
    assert 'testingNumIpsInput' in js_content
    assert 'testingNumDomainsInput' in js_content
    assert 'testingSshHost' in js_content
    assert 'testingSshUsername' in js_content
    assert 'testingSshPassword' in js_content
    assert 'dynamicTestingIpFieldsContainer' in js_content
    assert 'dynamicTestingDomainFieldsContainer' in js_content
    assert 'renderDynamicTestingCapacityFields();' in js_content
    assert 'populateTestingFormFromProfile(true);' in js_content




