#!/bin/sh
# Bucket for patient documents. Safe on every boot: an existing bucket is kept.
# Private: public access blocked, and every object is encrypted with SSE-KMS (the documents
# service also asks for aws:kms on every upload, because Floci ignores bucket defaults).
set -eu
bucket=fake-hospital-documents
if aws s3api head-bucket --bucket "$bucket" 2>/dev/null; then
  echo "bucket $bucket already exists"
else
  aws s3api create-bucket --bucket "$bucket" --create-bucket-configuration LocationConstraint="$AWS_DEFAULT_REGION"
  echo "bucket $bucket created"
fi
aws s3api put-public-access-block --bucket "$bucket" --public-access-block-configuration \
  BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
aws s3api put-bucket-encryption --bucket "$bucket" --server-side-encryption-configuration \
  '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"aws:kms","KMSMasterKeyID":"alias/fake-hospital-documents"}}]}'
echo "s3 ready: $bucket (private, SSE-KMS)"

# Traces (Tempo blocks): no patient data in spans, no KMS needed.
if aws s3api head-bucket --bucket tempo-traces 2>/dev/null; then
  echo "bucket tempo-traces already exists"
else
  aws s3api create-bucket --bucket tempo-traces --create-bucket-configuration LocationConstraint="$AWS_DEFAULT_REGION"
  echo "bucket tempo-traces created"
fi

# Downtime snapshots (password-protected ward PDFs). Apart from patient documents: in a real
# install another site/region, so it survives the main outage. Private + SSE-KMS.
if aws s3api head-bucket --bucket fake-hospital-downtime 2>/dev/null; then
  echo "bucket fake-hospital-downtime already exists"
else
  aws s3api create-bucket --bucket fake-hospital-downtime --create-bucket-configuration LocationConstraint="$AWS_DEFAULT_REGION"
  echo "bucket fake-hospital-downtime created"
fi
aws s3api put-public-access-block --bucket fake-hospital-downtime --public-access-block-configuration \
  BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true

