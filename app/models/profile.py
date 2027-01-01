from typing import List, Optional, Dict, Any
from pydantic import BaseModel, Field
import uuid
import datetime

class IPEntry(BaseModel):
    ip: str = Field(..., description="Outbound IPv4 address")
    helo_hostname: str = Field(..., description="rDNS / HELO hostname for this IP (e.g. server.example.org)")
    label: Optional[str] = Field(None, description="Optional label or note for this IP")
    interface: Optional[str] = Field(None, description="Optional network interface name")

class MailboxEntry(BaseModel):
    email: str = Field(..., description="Full email address (e.g. user1@domain.com)")
    password: Optional[str] = Field("DemoOnlyChangeMe", description="Plaintext or hashed password")
    quota_mb: int = Field(0, description="Quota in MB, 0 = unlimited")
    active: bool = Field(True, description="Account active status")

class AliasEntry(BaseModel):
    source: str = Field(..., description="Alias source (e.g. sales@domain.com)")
    destination: str = Field(..., description="Alias destination (e.g. user1@domain.com)")

class DomainEntry(BaseModel):
    domain: str = Field(..., description="Domain name (e.g. example.com)")
    assigned_ip: str = Field(..., description="Outbound IP assigned to this domain")
    assigned_helo: Optional[str] = Field(None, description="HELO hostname associated with assigned IP")
    is_helo_base_domain: bool = Field(False, description="True if this domain is the base domain of the assigned HELO hostname")
    mx_priority: Optional[int] = Field(None, description="MX priority override")
    mx_target: Optional[str] = Field(None, description="MX target override (domain or HELO)")
    dmarc_policy: Optional[str] = Field(None, description="Domain-specific DMARC policy override ('reject', 'quarantine', 'none')")
    mailbox_username: Optional[str] = Field(None, description="Optional primary mailbox username")
    mailbox_password: Optional[str] = Field(None, description="Optional primary mailbox password")
    mailboxes: List[MailboxEntry] = Field(default_factory=list)
    aliases: List[AliasEntry] = Field(default_factory=list)
    dkim_public_key: Optional[str] = Field(None, description="Parsed base64 DKIM public key")
    dkim_private_key: Optional[str] = Field(None, description="Local generated RSA private key (if generated locally)")

class SSHConfig(BaseModel):
    host: str = Field("", description="Remote server IP or hostname")
    port: int = Field(22, description="SSH port")
    username: str = Field("", description="SSH username")
    auth_type: str = Field("password", description="'password' or 'key'")
    password: Optional[str] = Field("", description="SSH password")
    key_path: Optional[str] = Field("", description="Path to SSH private key file")
    key_passphrase: Optional[str] = Field(None, description="Private key passphrase")

class MailPolicySettings(BaseModel):
    dkim_selector: str = Field("s2025", description="OpenDKIM selector name")
    dkim_bits: int = Field(2048, description="DKIM RSA key bits")
    dkim_gen_mode: str = Field("remote", description="'remote' (generate on server) or 'local' (generate in app)")
    spf_policy: str = Field("-all", description="'-all' (hard fail) or '~all' (soft fail)")
    include_all_server_ips_in_spf: bool = Field(False, description="Include all server outbound IPs in SPF record instead of only assigned IP")
    dmarc_policy: str = Field("reject", description="'reject', 'quarantine', or 'none'")
    dmarc_pct: int = Field(100, description="DMARC percentage (1-100)")
    dmarc_aspf: str = Field("r", description="Alignment mode for SPF: 'r' (relaxed) or 's' (strict)")
    dmarc_adkim: str = Field("r", description="Alignment mode for DKIM: 'r' (relaxed) or 's' (strict)")
    dmarc_rua_enabled: bool = Field(True, description="Include rua=mailto:dmarc@<domain>")
    dmarc_ruf_enabled: bool = Field(True, description="Include ruf=mailto:postmaster@<domain>")
    mx_target_type: str = Field("domain", description="'domain' (domain itself) or 'helo' (HELO hostname)")
    default_mx_priority: int = Field(10, description="Default MX priority (10)")
    stagger_mx_priority: bool = Field(False, description="Stagger MX priority 10, 15, 20... per domain")
    server_a_record_mode: str = Field("helo_only", description="'helo_only' (only on HELO root domains), 'all', or 'none'")

class ServerDefaults(BaseModel):
    default_hostname: str = Field("server.example.org", description="Main server FQDN")
    webmail_hostname: str = Field("", description="Canonical hostname for Webmail (e.g. server.domain.com)")
    default_domain: str = Field("example.org", description="Default domain for Postfix origin")
    dkim_selector: str = Field("s2025", description="OpenDKIM selector name")
    db_name: str = Field("mailserver", description="MariaDB database name")
    db_user: str = Field("mailadmin", description="MariaDB user")
    db_password: str = Field("DemoOnlyChangeMe", description="MariaDB password")
    db_root_password: str = Field("DemoOnlyChangeMe", description="MariaDB root password")
    certbot_admin_email: str = Field("admin@example.org", description="Certbot notifications email")
    skip_ssl: bool = Field(False, description="Skip certbot SSL generation if DNS is not yet ready")
    enable_rainloop: bool = Field(True, description="Install and configure Rainloop / SnappyMail Webmail")
    webmail_path: str = Field("/var/www/html/webmail", description="Filesystem directory for webmail")
    webmail_admin_password: str = Field("DemoOnlyChangeMe", description="Webmail admin password")
    plain_password_scheme: bool = Field(True, description="Use PLAIN scheme in Dovecot/MySQL (Insecure - use SHA512-CRYPT for production)")
    vmail_uid: int = Field(150, description="UID for vmail system user")
    vmail_gid: int = Field(150, description="GID for vmail system group")
    mongo_admin_user: str = Field("DemoAdmin", description="MongoDB admin user for Testing Server")
    mongo_admin_password: Optional[str] = Field("DemoOnlyChangeMe", description="MongoDB admin password for Testing Server")

class BuildProfile(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    profile_name: str = Field("Default Build Profile", description="Profile human-readable label")
    created_at: str = Field(default_factory=lambda: datetime.datetime.now(datetime.timezone.utc).isoformat())
    ssh_config: SSHConfig = Field(default_factory=SSHConfig)
    server_defaults: ServerDefaults = Field(default_factory=ServerDefaults)
    policy: MailPolicySettings = Field(default_factory=MailPolicySettings)
    ips: List[IPEntry] = Field(default_factory=list)
    domains: List[DomainEntry] = Field(default_factory=list)
    server_type: str = Field("SMTP Server", description="'SMTP Server' or 'Testing Server'")
    port_25_active: bool = Field(True, description="Whether outbound port 25 is confirmed active")

class ValidationErrorItem(BaseModel):
    field: str
    message: str
    item_type: str # 'ip', 'domain', 'ssh', 'general', 'policy'
    index: Optional[int] = None

class ValidationResult(BaseModel):
    valid: bool
    errors: List[ValidationErrorItem] = Field(default_factory=list)
    warnings: List[ValidationErrorItem] = Field(default_factory=list)
    stats: Dict[str, Any] = Field(default_factory=dict)

IPConfig = IPEntry
MailboxConfig = MailboxEntry
DomainConfig = DomainEntry
PolicyConfig = MailPolicySettings

