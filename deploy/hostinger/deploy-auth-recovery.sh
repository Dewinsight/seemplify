#!/usr/bin/env bash
# Scoped incident release through the existing core Compose / Dokploy network.
# No Identity, frontend, database, proxy or unrelated app is restarted.
set -Eeuo pipefail
test "$(hostname)" = srv1903452 || { echo 'Wrong production host'; exit 90; }
sha="${1:?exact tested main SHA required}"
[[ "$sha" =~ ^[0-9a-f]{40}$ ]] || exit 91
backup="${2:?verified root-only backup directory required}"
[[ "$backup" == /opt/seemplify/backups/incident-20261130/* ]] || exit 92
test -s "$backup/manifest.json"
root="/opt/seemplify/releases/$sha"
test -f "$root/recruiter/backend/utils/organizationRoles.js"
test -f "$root/performance/backend/services/sessionStore.js"
exec 9>/var/lock/seemplify-production-deploy.lock
flock --exclusive --wait 1800 9
umask 077
state="/opt/seemplify/backups/incident-20261130/release-$sha"
install -d -m 700 "$state"
export AUTH_RECOVERY_SHA="$sha" AUTH_RECOVERY_STATE="$state"
python3 - <<'PY'
import os,pathlib,json,subprocess,re
state=pathlib.Path(os.environ['AUTH_RECOVERY_STATE']); pins={}; images={}
env=pathlib.Path('/opt/seemplify/secrets/core-apps.env').read_text()
for app in ['recruiter','performance','leave']:
 key=app.upper()+'_BACKEND_IMAGE';m=re.search(r'^'+key+r'=(.*)$',env,re.M)
 pins[key]=m.group(1) if m else None
 d=json.loads(subprocess.check_output(['docker','inspect','seemplify-core-'+app+'-backend-1']))[0]
 images[app]=d['Config']['Image']
assert not (state/'before.json').exists(), 'This exact release already has rollback state; inspect before retrying'
(state/'before.json').write_text(json.dumps({'pins':pins,'images':images},indent=2))
PY

# Build with the repository's existing Dockerfiles and installed BuildKit
# cache. Logs stay root-only and rollback images are retained.
for app in recruiter performance leave; do
  source_app="$app"
  [[ "$app" != leave ]] || source_app=leave-management
  echo "Building $app backend at $sha"
  if ! docker build --label "org.opencontainers.image.revision=$sha" \
      -t "seemplify/$app-backend:hostinger-$sha" "$root/$source_app/backend" >"$state/build-$app.log" 2>&1; then
    echo "Build failed for $app; existing containers unchanged. Private log: $state/build-$app.log"
    exit 1
  fi
done

pin_images() {
  python3 - "$1" <<'PY'
import os,pathlib,re,json,sys
p=pathlib.Path('/opt/seemplify/secrets/core-apps.env');s=p.read_text();before=json.loads((pathlib.Path(os.environ['AUTH_RECOVERY_STATE'])/'before.json').read_text())
for app in ['recruiter','performance','leave']:
 key=app.upper()+'_BACKEND_IMAGE'
 value=('seemplify/'+app+'-backend:hostinger-'+os.environ['AUTH_RECOVERY_SHA']) if sys.argv[1]=='new' else before['pins'][key]
 pattern=r'^'+key+r'=.*(?:\n|$)'
 if value is None:s=re.sub(pattern,'',s,flags=re.M)
 elif re.search(pattern,s,re.M):s=re.sub(pattern,key+'='+value+'\n',s,flags=re.M)
 else:s=s.rstrip('\n')+'\n'+key+'='+value+'\n'
temp=p.with_name('.core-apps.env.auth-recovery');temp.write_text(s);temp.chmod(0o600);temp.replace(p)
PY
}
compose=(docker compose --env-file /opt/seemplify/secrets/shared-infrastructure.env \
  --env-file /opt/seemplify/secrets/core-apps.env -f /opt/seemplify/deploy/hostinger/core-apps.compose.yml)
rollback() {
  trap - ERR
  echo 'Health verification failed; restoring previous backend images'
  pin_images old
  # Explicitly select the previous running images even when the original env
  # did not pin them (Compose defaults may point at a different release).
  while IFS='=' read -r key value; do export "$key=$value"; done < <(python3 - <<'PY'
import os,json,pathlib
state=json.loads((pathlib.Path(os.environ['AUTH_RECOVERY_STATE'])/'before.json').read_text())
for app,value in state['images'].items():print(app.upper()+'_BACKEND_IMAGE='+value)
PY
)
  "${compose[@]}" up -d --no-deps recruiter-backend performance-backend leave-backend >"$state/rollback.log" 2>&1
  echo rolled_back >"$state/status"
  exit 1
}
pin_images new
trap rollback ERR
"${compose[@]}" config --quiet
"${compose[@]}" up -d --no-deps recruiter-backend performance-backend leave-backend >"$state/deploy.log" 2>&1
for app in recruiter performance leave; do
  name="seemplify-core-$app-backend-1"; healthy=false
  for _ in $(seq 1 90); do
    status=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$name")
    [[ "$status" == healthy ]] && { healthy=true; break; }
    [[ "$status" == exited || "$status" == dead ]] && break
    sleep 2
  done
  test "$healthy" = true
  test "$(docker inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$name")" = "$sha"
  echo "$app backend healthy at $sha"
done
for url in https://api.seemplifyai.com/api/health https://api-performance.seemplifyai.com/health https://api-leave.seemplifyai.com/health; do
  curl --fail --silent --show-error --max-time 30 "$url" >/dev/null
done
echo healthy >"$state/status"
trap - ERR
echo "Scoped release healthy: $sha"
