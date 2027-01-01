# VPS Server Builder

A FastAPI dashboard for managing Linux mail infrastructure, domain assignments and mailboxes. The browser interface includes SMTP and testing wizards, SSH provisioning, DNS configuration, progress tracking and Excel inventory views.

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
