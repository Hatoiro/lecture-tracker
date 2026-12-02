import sys, json, datetime
import os; sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
import numpy as np
from core.slides import SlideDeck
from core.session import Session
from core import notes
case=json.load(open(sys.argv[1]))
nodeck = len(sys.argv)>2
def hv(t):
    v=np.zeros(64)
    cs=list(t)
    for i in range(len(cs)-1):
        h=(ord(cs[i])*31+ord(cs[i+1])*7)%64
        v[h]+=1
    n=np.linalg.norm(v); return v/n if n>0 else v
class E:
    def encode(self, x):
        return hv(x) if isinstance(x,str) else np.array([hv(t) for t in x])
deck = SlideDeck.empty() if nodeck else SlideDeck(case["texts"], mode=case["mode"], units=case["units"], pdf_pages=case["pdf_pages"], path="sample.pdf")
clock={"t":datetime.datetime(2026,12,1,9,0,0)}
s=Session(deck,E(),start_page=None if nodeck else 0,notes_path=None,use_ai=False,now=lambda:clock["t"])
for i,u in enumerate(case["utts"]):
    clock["t"]=datetime.datetime(2026,12,1,9,0,0)+datetime.timedelta(seconds=25*(i+1))
    s.handle_transcript(u)
    if i==20: s.split_topic()
s.finish(wait=0)
out={"spans":[[x["page"],x["topic"],x["off"],x["reason"],x["text"]] for x in s.spans],"md":"\n".join(notes.md_lines(s,True))}
json.dump(out,open(sys.argv[1]+(".nd" if nodeck else "")+".py.out","w"),ensure_ascii=False)
