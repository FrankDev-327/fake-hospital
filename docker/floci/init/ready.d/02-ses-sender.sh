#!/bin/sh
# SES only sends from verified identities, on Floci as on AWS. Floci verifies an address
# instantly (no inbox step) and verifying again is harmless, so this is safe on every boot.
# Sent mails: http://localhost:4566/_aws/ses
set -eu
aws ses verify-email-identity --email-address "$SES_SENDER"
echo "ses sender verified: $SES_SENDER"
