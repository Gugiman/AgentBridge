# Lädt Konfiguration und alle Optionslisten des alten Konfigurators (configuratorware) nach data/.
import json, sys, urllib.request
B = 'https://configw-stage2.lobo-home.de/frontendapi'
ITEM = sys.argv[1] if len(sys.argv) > 1 else '182261'
Q = '_language=de_DE&_channel=_default&_customernumber=e3778fc4f10cdec85a727b69baaf74dd'
def call(path, body=None):
    req = urllib.request.Request(f'{B}/{path}?{Q}', data=json.dumps(body).encode() if body is not None else None,
                                 headers={'Content-Type': 'application/json'})
    return json.load(urllib.request.urlopen(req))
cfg = call(f'configuration/loadbyitemidentifier/{ITEM}')
json.dump(cfg, open(f'data/configuration_{ITEM}.json', 'w'), ensure_ascii=False, indent=1)
out = {}
for oc in cfg['optionclassifications']:
    out[oc['identifier']] = call(f"options/list/{ITEM}/{oc['identifier']}", {'configuration': cfg})
json.dump(out, open(f'data/options_{ITEM}.json', 'w'), ensure_ascii=False, indent=1)
print(len(out), 'Gruppen')
