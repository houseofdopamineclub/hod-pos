#!/usr/bin/env bash
set -euo pipefail
PROJECT=hod-tickets
ROLE=hodStoryPrivateMediaSigner
command -v gcloud >/dev/null || { echo "Install Google Cloud CLI and run gcloud auth login first."; exit 1; }
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
accounts=""
for fn in storyStudioAdmin storyStudioReview; do
  account=$(gcloud functions describe "$fn" --project="$PROJECT" --region=asia-south1 --format='value(serviceAccountEmail)')
  [[ "$account" == *".gserviceaccount.com" ]] || { echo "Deploy Story Studio first. Runtime account unavailable."; exit 1; }
  accounts="$accounts"$'\n'"$account"
done
echo "Grant only iam.serviceAccounts.signBlob to these actual Story Studio runtime accounts:"
printf '%s\n' "$accounts" | sed '/^$/d' | sort -u
echo "This permits private ten-minute media URLs. It does not publish Stories or change other bot schedules."
read -r -p "Type GRANT to approve: " answer
[[ "$answer" == GRANT ]] || { echo "Cancelled. Nothing changed."; exit 0; }
if gcloud iam roles describe "$ROLE" --project="$PROJECT" --format=json >"$tmp" 2>/dev/null; then
  python3 - "$tmp" <<'PY'
import json,sys
r=json.load(open(sys.argv[1]))
if set(r.get('includedPermissions',[])) != {'iam.serviceAccounts.signBlob'} or r.get('deleted'):
    sys.exit('STOP: Existing custom role differs. Nothing changed.')
PY
else
  gcloud iam roles create "$ROLE" --project="$PROJECT" --title="HOD Story private media signer" --permissions=iam.serviceAccounts.signBlob --stage=GA
fi
while IFS= read -r account; do
  [[ -n "$account" ]] || continue
  gcloud iam service-accounts add-iam-policy-binding "$account" --project="$PROJECT" \
    --member="serviceAccount:$account" --role="projects/$PROJECT/roles/$ROLE" --condition=None >/dev/null
done < <(printf '%s\n' "$accounts" | sed '/^$/d' | sort -u)
echo "Signing permissions configured. Allow propagation, then reopen a Story preview."
