from typing import Tuple
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives import serialization
import base64

def generate_local_dkim_keypair(bits: int = 2048) -> Tuple[str, str, str]:
    """
    Generates a 2048-bit (or specified bits) RSA keypair locally.
    Returns:
        private_key_pem (str): Standard PEM formatted private key
        public_key_b64 (str): Base64 encoded DER public key for DNS p= value
        dns_txt_record (str): Formatted RFC DKIM TXT record chunk
    """
    private_key = rsa.generate_private_key(
        public_exponent=65537,
        key_size=bits,
    )

    private_pem_bytes = private_key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.TraditionalOpenSSL, # PKCS#1 format compatible with OpenDKIM
        encryption_algorithm=serialization.NoEncryption()
    )
    private_key_pem = private_pem_bytes.decode("utf-8")

    public_key = private_key.public_key()
    public_der_bytes = public_key.public_bytes(
        encoding=serialization.Encoding.DER,
        format=serialization.PublicFormat.SubjectPublicKeyInfo
    )
    public_key_b64 = base64.b64encode(public_der_bytes).decode("ascii")

    return private_key_pem, public_key_b64
