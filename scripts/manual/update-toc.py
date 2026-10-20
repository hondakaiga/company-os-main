"""LibreOffice で開き、目次（ページ番号つき）を作り直して docx で保存し直す。"""
import os
import subprocess
import sys
import time

import uno
from com.sun.star.beans import PropertyValue

src, out = (os.path.abspath(a) for a in sys.argv[1:3])

proc = subprocess.Popen([
    'soffice', '--headless', '--invisible', '--nologo', '--norestore',
    '-env:UserInstallation=file:///tmp/lo_toc_profile',
    '--accept=socket,host=127.0.0.1,port=2002;urp;',
])
ctx = None
local = uno.getComponentContext()
resolver = local.ServiceManager.createInstanceWithContext('com.sun.star.bridge.UnoUrlResolver', local)
for _ in range(60):
    try:
        ctx = resolver.resolve('uno:socket,host=127.0.0.1,port=2002;urp;StarOffice.ComponentContext')
        break
    except Exception:
        time.sleep(0.5)
desktop = ctx.ServiceManager.createInstanceWithContext('com.sun.star.frame.Desktop', ctx)


def prop(name, value):
    p = PropertyValue()
    p.Name, p.Value = name, value
    return p


doc = desktop.loadComponentFromURL(uno.systemPathToFileUrl(src), '_blank', 0, (prop('Hidden', True),))
indexes = doc.getDocumentIndexes()
for i in range(indexes.getCount()):
    indexes.getByIndex(i).update()
doc.refresh()
doc.storeToURL(uno.systemPathToFileUrl(out), (prop('FilterName', 'MS Word 2007 XML'),))
doc.close(True)
try:
    desktop.terminate()
except Exception:
    pass
proc.wait(timeout=30)
print('toc updated')
