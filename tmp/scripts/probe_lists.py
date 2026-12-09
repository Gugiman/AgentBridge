# Schaltet Optionen um und zeigt danach die erlaubten Optionen der genannten Gruppen.
# Aufruf: probe_lists.py "gruppe=option,..." gruppe1 gruppe2 ...
import json, sys, urllib.request
B='https://configw-stage2.lobo-home.de/frontendapi'; Q='_language=de_DE&_channel=_default&_customernumber=e3778fc4f10cdec85a727b69baaf74dd'
def post(p,b): return json.load(urllib.request.urlopen(urllib.request.Request(f'{B}/{p}?{Q}',data=json.dumps(b).encode(),headers={'Content-Type':'application/json'})))
import os; ITEM=os.environ.get('ITEM','182261'); c=json.load(open(f'data/configuration_{ITEM}.json'))
for p in sys.argv[1].split(','):
    if p:
        g,o=p.split('='); r=post('configuration/switchoption',{'configuration':c,'switchedOptions':{g:{'identifier':o,'amount':1}}})
        c=r['configuration'] if 'configuration' in r else r
        if r.get('check_results'): print('check', p, json.dumps(r['check_results'],ensure_ascii=False)[:400])
sel={oc['identifier']:[s['title'] for s in oc['selectedoptions']] for oc in c['optionclassifications']}
for g in sys.argv[2:]:
    l=post(f'options/list/{ITEM}/{g}',{'configuration':c}); print(g, 'gewählt', sel.get(g), '| erlaubt', [x['title'] for x in l])
