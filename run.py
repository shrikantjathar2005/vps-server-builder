#!/usr/bin/env python3
"""
Multi-Domain Multi-IP Mail Server Provisioner GUI
Starter script.
"""
import sys
import argparse
import uvicorn

def main():
    parser = argparse.ArgumentParser(description="Multi-Domain Multi-IP Mail Server Provisioner GUI")
    parser.add_argument("--host", default="127.0.0.1", help="Host address to bind (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8000, help="Port to bind (default: 8000)")
    parser.add_argument("--reload", action="store_true", default=True, help="Enable auto-reload for development (default: True)")

    args = parser.parse_args()

    print("=" * 70)
    print(" STARTING MULTI-DOMAIN MULTI-IP MAIL SERVER PROVISIONER GUI")
    print(f" Dashboard URL: http://{args.host}:{args.port}")
    print("=" * 70)

    uvicorn.run("app.main:app", host=args.host, port=args.port, reload=True)

if __name__ == "__main__":
    main()
