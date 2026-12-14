#!/bin/bash
# Run as root in a clean Ubuntu sandbox, before snapshotting. No files from applicants.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y --no-install-recommends python3-venv libreoffice-writer fonts-liberation fonts-crosextra-carlito fonts-crosextra-caladea fonts-dejavu-core fonts-noto-core ca-certificates
python3 -m venv /opt/cv
/opt/cv/bin/pip install --no-cache-dir --no-deps --only-binary=:all: PyMuPDF==2.2
apt-get clean
soffice --version
/opt/cv/bin/python -c 'import pymupdf;print(pymupdf.__version__)'
