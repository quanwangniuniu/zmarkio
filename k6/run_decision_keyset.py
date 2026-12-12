"""MED-533: seed synthetic data and benchmark only disposable local Docker services.

Usage: python3 k6/run_decision_keyset.py
Requires local Docker; does not use .env or the development database.
"""
import base64
import hashlib
import hmac
import json
import os
from pathlib import Path
import secrets
import subprocess
import tempfile
import time
from urllib.parse import urlencode

ROOT = Path(__file__).resolve().parents[1]


def run(args, *, data=None, capture=True, check=True):
    result = subprocess.run(args, input=data, text=True, capture_output=capture)
    if check and result.returncode:
        # Do not include argv: container environment arguments contain disposable credentials.
        raise RuntimeError(f'Command failed with exit code {result.returncode}')
    return result


def b64(value):
    return base64.urlsafe_b64encode(value).decode().rstrip('=')


def main():
    # Refuse remote Docker contexts: this harness creates and deletes its own containers.
    endpoint = os.environ.get('DOCKER_HOST') or json.loads(
        run(['docker', 'context', 'inspect']).stdout)[0]['Endpoints']['docker']['Host']
    if not endpoint.startswith('unix://'):
        raise SystemExit('A local Unix-socket Docker endpoint is required')
    docker = ['docker', '--host', endpoint]
    suffix = secrets.token_hex(4)
    network, db, app = [f'med533-{kind}-{suffix}' for kind in ('net', 'db', 'app')]
    password, signing_key = secrets.token_hex(24), secrets.token_hex(32)
    image = f'med533-bench:{suffix}'

    def sql(query):
        return run(docker + ['exec', '-i', db, 'psql', '-X', '-At', '-v', 'ON_ERROR_STOP=1',
                            '-U', 'postgres', '-d', 'med533_bench'], data=query).stdout.strip()

    with tempfile.TemporaryDirectory(prefix='med533-k6-') as directory:
        output = Path(directory)
        output.chmod(0o777)  # k6 runs as an unprivileged container user; only synthetic inputs/results live here.
        try:
            run(docker + ['network', 'create', network])
            run(docker + ['run', '-d', '--name', db, '--network', network,
                          '-e', f'POSTGRES_PASSWORD={password}', '-e', 'POSTGRES_DB=med533_bench', 'postgres:16-alpine'])
            for _ in range(60):
                if run(docker + ['exec', db, 'pg_isready', '-U', 'postgres'], check=False).returncode == 0:
                    break
                time.sleep(1)
            sql('''
                CREATE TABLE public.core_organization(id bigint PRIMARY KEY, slug text);
                CREATE TABLE public.core_customuser(id bigint PRIMARY KEY, email text,
                    is_active boolean, is_superuser boolean, auth_token_version integer,
                    current_organization_id bigint, organization_id bigint);
                INSERT INTO public.core_organization VALUES (1, 'med533');
                INSERT INTO public.core_customuser VALUES (1, 'synthetic@example.invalid', true, false, 0, 1, 1),
                    (2, 'synthetic2@example.invalid', true, false, 0, 1, 1);
                CREATE SCHEMA org_med533;
                SET search_path TO org_med533, public;
                CREATE TABLE core_project(id bigint PRIMARY KEY, name text, organization_id bigint, is_deleted boolean);
                CREATE TABLE core_projectmember(user_id bigint, project_id bigint, role text, is_active boolean, is_deleted boolean);
                INSERT INTO core_project VALUES (1, 'Synthetic A', 1, false), (2, 'Synthetic B', 1, false);
                INSERT INTO core_projectmember VALUES (1, 1, 'viewer', true, false);
                CREATE TABLE meetings_meeting(id bigint PRIMARY KEY);
            ''')
            for migration in sorted((ROOT / 'services/decision-service/migrations').glob('*.sql')):
                sql('SET search_path TO org_med533, public;\n' + migration.read_text())
            sql('''
                SET search_path TO org_med533, public;
                INSERT INTO decisions(created_at, updated_at, is_deleted, title, context_summary,
                    status, topic, risk_level, author_id, committed_at, project_id, project_seq, slug)
                SELECT '2026-01-01'::timestamptz + (n / 3) * interval '1 second', now(), n % 10 = 0,
                    'Synthetic campaign ' || n, 'Synthetic context 50%_off',
                    CASE WHEN n % 3 = 0 THEN 'DRAFT' ELSE 'COMMITTED' END,
                    CASE WHEN n % 2 = 0 THEN 'pricing' ELSE 'creative' END,
                    CASE WHEN n % 2 = 0 THEN 'LOW' ELSE 'HIGH' END,
                    CASE WHEN n % 2 = 0 THEN 1 ELSE 2 END,
                    CASE WHEN n % 3 <> 0 THEN '2026-02-01'::timestamptz END,
                    CASE WHEN n <= 100000 THEN 1 ELSE 2 END, n, 'synthetic-' || n
                FROM generate_series(1, 200000) n;
                INSERT INTO decision_options(created_at, updated_at, decision_id, text, is_selected)
                    SELECT now(), now(), id, 'Synthetic selected option', true FROM decisions WHERE id % 2 = 0;
                INSERT INTO decision_reviews(created_at, updated_at, decision_id, outcome_text, reflection_text, reviewed_at)
                    SELECT now(), now(), id, 'Synthetic outcome', 'Synthetic reflection', now() FROM decisions WHERE id % 7 = 0;
                ANALYZE decisions;
                ANALYZE decision_options;
                ANALYZE decision_reviews;
            ''')
            cases = []
            for mode, params, extra in [
                ('plain', {}, ''),
                ('search', {'q': '50%_off'}, " AND context_summary ILIKE '%50!%!_off%' ESCAPE '!'"),
                ('combined', {'q': 'campaign', 'topic': 'pricing', 'risk_level': 'LOW', 'author_id': '1',
                              'status': 'COMMITTED', 'created_from': '2026-01-01T00:00:00Z',
                              'created_to': '2027-01-01T00:00:00Z', 'committed_from': '2026-02-01T00:00:00Z',
                              'committed_to': '2026-02-02T00:00:00Z'},
                 " AND topic = 'pricing' AND risk_level = 'LOW' AND author_id = 1 AND status = 'COMMITTED'"
                 " AND created_at >= '2026-01-01' AND created_at < '2027-01-01'"
                 " AND committed_at >= '2026-02-01' AND committed_at < '2026-02-02' AND title ILIKE '%campaign%'"),
            ]:
                where = 'project_id = 1 AND is_deleted = false' + extra
                count = int(sql(f'SELECT count(*) FROM org_med533.decisions WHERE {where}'))
                for depth, skip in [('first', 0), ('middle', count // 200 * 100), ('deep', count * 8 // 1000 * 100)]:
                    token = '0'
                    if skip:
                        anchor = sql(f"""SELECT ((extract(epoch FROM created_at) * 10000000)::bigint + 621355968000000000)::text
                            || ':' || id::text FROM org_med533.decisions WHERE {where}
                            ORDER BY created_at DESC, id DESC OFFSET {skip - 1} LIMIT 1""")
                        token = 'v1.' + b64(anchor.encode())
                    cases.append({'name': f'{mode}_{depth}', 'skipped_rows': skip,
                                  'query': urlencode({'project_id': 1, 'pageSize': 100, 'pageToken': token, **params})})
            (output / 'cases.json').write_text(json.dumps(cases))
            # Build the actual service, including this worktree's changes.
            run(docker + ['build', '-q', '-t', image, str(ROOT / 'services/decision-service')], capture=False)
            run(docker + ['run', '-d', '--name', app, '--network', network,
                          '-e', 'DECISION_SERVICE_STORAGE=postgres', '-e', f'DJANGO_JWT_SIGNING_KEY={signing_key}',
                          '-e', f'ConnectionStrings__DecisionDb=Host={db};Database=med533_bench;Username=postgres;Password={password}',
                          image])
            for _ in range(60):
                if run(docker + ['exec', app, 'curl', '-fsS', 'http://localhost:8080/ready'], check=False).returncode == 0:
                    break
                time.sleep(1)
            payload = b64(json.dumps({'user_id': 1, 'token_type': 'access', 'auth_token_version': 0,
                                     'exp': int(time.time()) + 3600}).encode())
            unsigned = b64(b'{"alg":"HS256","typ":"JWT"}') + '.' + payload
            token = unsigned + '.' + b64(hmac.new(signing_key.encode(), unsigned.encode(), hashlib.sha256).digest())
            result = run(docker + ['run', '--rm', '--network', network,
                                  '-v', f'{ROOT / "k6/scripts/scenarios"}:/scripts:ro',
                                  '-v', f'{output}:/results', '-e', 'CASES_FILE=/results/cases.json',
                                  '-e', f'DECISION_SERVICE_URL=http://{app}:8080', '-e', f'K6_TOKEN={token}',
                                  '-e', f'VUS={os.environ.get("VUS", "5")}', '-e', f'DURATION={os.environ.get("DURATION", "45s")}',
                                  'grafana/k6:0.54.0', 'run', '/scripts/decision-list-keyset.js'], capture=False, check=False)
            summary = json.loads((output / 'keyset-summary.json').read_text())
            if result.returncode or not summary['passed']:
                raise SystemExit('MED-533 performance checks failed (see summary above)')
        finally:
            run(docker + ['rm', '-f', '-v', app, db], check=False)
            run(docker + ['network', 'rm', network], check=False)
            run(docker + ['image', 'rm', image], check=False)


if __name__ == '__main__':
    main()
