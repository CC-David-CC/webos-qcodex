#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")"
exec nice -n 6 taskset -c "${NATIVE_CPUS:-4-7}" bash isolated.sh
