#!/usr/bin/env python3
"""Call the Stripe API with the production key without ever printing it.

Run it through ops/stripe-api.sh, which takes STRIPE_SECRET_KEY from the VPS .env.
  ops/stripe-api.sh MODE                                  live or test key (prints only the kind)
  ops/stripe-api.sh GET /v1/products limit=3              read
  ops/stripe-api.sh --write POST /v1/prices k=v ...       change the account (needs --write)
Works with the Python 3.9 that ships with macOS. Any copy of the key in a reply is replaced by [key].
"""
import base64
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

USAGE = 'usage: ops/stripe-api.sh MODE | GET /v1/... [k=v ...] | --write POST|DELETE /v1/... [k=v ...]'


def main(argv):
    key = os.environ.get('STRIPE_SECRET_KEY', '')
    if not key:
        sys.exit('STRIPE_SECRET_KEY is empty: run this through ops/stripe-api.sh')
    write = False
    if argv and argv[0] == '--write':
        write = True
        argv = argv[1:]
    if argv == ['MODE']:
        kinds = {'sk_live': 'live secret', 'sk_test': 'test secret', 'rk_live': 'live restricted', 'rk_test': 'test restricted'}
        print(kinds.get(key[:7], 'unknown kind'))
        return 0
    if len(argv) < 2:
        sys.exit(USAGE)
    method, path = argv[0].upper(), argv[1]
    if method not in ('GET', 'POST', 'DELETE'):
        sys.exit('method must be GET, POST or DELETE')
    if method != 'GET' and not write:
        sys.exit('%s changes the live Stripe account: add --write before the method if you mean it' % method)
    if not path.startswith('/v1/') or any(c in path for c in ' ?#'):
        sys.exit('path must look like /v1/products (put query values after it as k=v)')
    params = []
    for arg in argv[2:]:
        if '=' not in arg:
            sys.exit('parameters are k=v, got: %s' % arg)
        params.append(tuple(arg.split('=', 1)))
    data = urllib.parse.urlencode(params)
    url = 'https://api.stripe.com' + path
    body_bytes = None
    if method == 'GET':
        if data:
            url += '?' + data
    else:
        body_bytes = data.encode()
    req = urllib.request.Request(url, data=body_bytes, method=method)
    req.add_header('Authorization', 'Basic ' + base64.b64encode((key + ':').encode()).decode())
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            body = json.load(r)
            status = r.status
    except urllib.error.HTTPError as e:
        status = e.code
        try:
            body = json.load(e)
        except ValueError:
            body = {'error': 'HTTP %d with a body that is not JSON' % e.code}
    except urllib.error.URLError as e:
        sys.exit('could not reach Stripe: %s' % e.reason)
    print(json.dumps(body, indent=1).replace(key, '[key]'))
    return 0 if status < 400 else 1


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
