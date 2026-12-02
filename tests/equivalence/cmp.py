import json, sys
for f in sys.argv[1:]:
    a=json.load(open(f+".py.out")); b=json.load(open(f+".js.out"))
    sp_ok = a["spans"]==b["spans"]
    md_ok = a["md"]==b["md"]
    print(f, "spans", "OK" if sp_ok else "DIFF", "md", "OK" if md_ok else "DIFF", len(a["spans"]))
    if not sp_ok:
        for i,(x,y) in enumerate(zip(a["spans"],b["spans"])):
            if x!=y: print("  first diff at", i, x[:4], y[:4]); print("   ", x[4][:60]); print("   ", y[4][:60]); break
    if not md_ok:
        al=a["md"].splitlines(); bl=b["md"].splitlines()
        for i,(x,y) in enumerate(zip(al,bl)):
            if x!=y: print("  md diff line", i); print("   py:", x[:150]); print("   js:", y[:150]); break
        if len(al)!=len(bl): print("  md lines", len(al), len(bl))
