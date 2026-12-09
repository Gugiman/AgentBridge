# Schaltet je eine Option um und vergleicht den Preis (Kundenpreis total / Listenpreis netTotal) mit der Grundkonfiguration.
import json, sys, urllib.request
B='https://configw-stage2.lobo-home.de/frontendapi'; Q='_language=de_DE&_channel=_default&_customernumber=e3778fc4f10cdec85a727b69baaf74dd'
def post(p,b): return json.load(urllib.request.urlopen(urllib.request.Request(f'{B}/{p}?{Q}',data=json.dumps(b).encode(),headers={'Content-Type':'application/json'})))
base=json.load(open('data/configuration_182261.json'))
def calc(c): r=post('calculation',c); return r['total'], r['netTotal']
b=calc(base); print('basis', b)
for spec in sys.argv[1:]:   # gruppe=option[,gruppe=option]
    sw={g:{'identifier':o,'amount':1} for g,o in (p.split('=') for p in spec.split(','))}
    r=post('configuration/switchoption',{'configuration':base,'switchedOptions':sw})
    c=r.get('configuration',r); t=calc(c)
    print(spec, t, 'faktor kunde %.4f liste %.4f'%(t[0]/b[0], t[1]/b[1]), 'diff', round(t[0]-b[0],2), round(t[1]-b[1],2), '| check', json.dumps(r.get('check_results') or c.get('check_results'),ensure_ascii=False)[:300])
