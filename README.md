# VPS Server Builder

**Infrastructure automation for Linux mail servers**

[![View Application](https://img.shields.io/badge/View%20Application-2563eb?style=for-the-badge)](#application-preview)

VPS Server Builder uses FastAPI and SSH to provision mail infrastructure. Its dashboard guides operators through server setup, DNS configuration, and mailbox management for multi-domain deployments.

- Automate Postfix, Dovecot, OpenDKIM, MariaDB, and TLS setup with staged provisioning scripts.
- Generate DNS records and track deployment progress, terminal output, and recovery checkpoints.
- Manage servers, domains, and mailboxes through an Excel-backed inventory.

## Application preview

The dashboard below uses the sample inventory included in this repository. [Run the app locally](#local-demo) to try the interactive version.

![VPS Server Builder dashboard showing sample server, domain, and mailbox counts](docs/dashboard.png)

## Local demo

Use Python 3.11 or later. The three included workbooks contain synthetic inventory and documentation IP addresses.

```sh
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
cp -n examples/*.xlsx .
python run.py
```

Open [the dashboard](http://127.0.0.1:8000/). Set `MONGODB_URI` to select a MongoDB instance for progress tracking. The default points to localhost.

## Configuration

This copy is for demonstration. Replace example password defaults and supply your own credentials before operating a server. Provisioning runs commands on the selected host. Keep working inventories, generated configurations and credentials outside Git. The tracked Demo workbooks are fixtures and should contain synthetic data only.
