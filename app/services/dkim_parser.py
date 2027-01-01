import re
from typing import Optional, Dict

def parse_dkim_txt_content(raw_txt: str) -> Optional[str]:
    """
    Extracts the base64 public key (p=...) from an OpenDKIM generated .txt file.
    Handles multi-line quoted strings, whitespace, and semicolons.
    """
    if not raw_txt or not isinstance(raw_txt, str):
        return None

    # First, strip comments starting with ';' that are at the end of lines or on separate lines
    lines = []
    for line in raw_txt.splitlines():
        # Remove trailing comment after closing parenthesis if any
        c_idx = line.find(";")
        # If ';' is outside of quotes, ignore the rest
        # But DKIM records have 'v=DKIM1; k=rsa; ' inside quotes.
        # OpenDKIM comments usually start after the ')' or on lines like '; ----- DKIM key'
        if line.strip().startswith(";"):
            continue
        lines.append(line)
    
    clean_txt = " ".join(lines)

    # Extract everything inside the quotes or look for p=
    # Regex for p= followed by base64 chars possibly split across quotes "..." "..."
    # Match p= up to closing quote or semicolon
    # First find all quoted strings
    quoted_parts = re.findall(r'"([^"]*)"', clean_txt)
    
    combined_record = ""
    if quoted_parts:
        combined_record = "".join(quoted_parts)
    else:
        combined_record = clean_txt

    # Now search for p= in combined record
    p_match = re.search(r'p=([A-Za-z0-9+/=]+)', combined_record)
    if p_match:
        return p_match.group(1).strip()

    # Fallback pattern if no quotes
    fallback_match = re.search(r'p=\s*([A-Za-z0-9+/=\s]+)', clean_txt)
    if fallback_match:
        raw_val = fallback_match.group(1)
        # remove spaces, quotes, parentheses, semicolons
        clean_val = re.sub(r'["\s\(\);]', '', raw_val)
        if len(clean_val) > 50: # Valid 1024 or 2048-bit RSA key is long
            return clean_val

    return None

def parse_multiple_dkim_keys(key_files_map: Dict[str, str]) -> Dict[str, Optional[str]]:
    """
    Given a dict of domain -> raw .txt file content,
    returns a dict of domain -> extracted base64 public key.
    """
    result = {}
    for domain, raw_content in key_files_map.items():
        result[domain] = parse_dkim_txt_content(raw_content)
    return result
