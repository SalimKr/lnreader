"""Smoke test a clean preview install. No account, user files or external test services."""
import os
import re
import subprocess
import time
from pathlib import Path
from xml.etree import ElementTree as ET

APP = 'com.rajarsheechatterjee.LNReader.preRelease'
out = Path('book-evidence')
out.mkdir(exist_ok=True)


def adb(*args):
    return subprocess.check_output(['adb', *args], timeout=40)


def note(label, value):
    line = f'- {label} — {value}'
    print(line, flush=True)
    for path in (out / 'report.md', Path(os.environ['GITHUB_STEP_SUMMARY'])):
        with path.open('a') as f:
            print(line, file=f)


def launch():
    adb('shell', 'monkey', '-p', APP, '-c', 'android.intent.category.LAUNCHER', '1')
    time.sleep(4)


def screen():
    try:
        adb('shell', 'uiautomator', 'dump', '/sdcard/books.xml')
        root = ET.fromstring(adb('exec-out', 'cat', '/sdcard/books.xml'))
        return [(n.get('text', '') + ' ' + n.get('content-desc', ''), n.get('bounds', ''))
                for n in root.iter('node')]
    except (ET.ParseError, subprocess.CalledProcessError):
        return []


def photo(label):
    (out / (label + '.png')).write_bytes(adb('exec-out', 'screencap', '-p'))


def find(pattern, tap=False, timeout=24, required=True):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        for text, bounds in screen():
            if re.search(pattern, text, re.I):
                if tap:
                    x, y, r, b = map(int, re.findall(r'\d+', bounds))
                    adb('shell', 'input', 'tap', str((x+r)//2), str((y+b)//2))
                    time.sleep(1)
                return text.strip()
        time.sleep(.5)
    if required:
        raise RuntimeError('Missing UI element: ' + pattern)
    return ''


def press(pattern):
    find(pattern, tap=True)


def books():
    press(r'\bBrowse\b')
    press('Book sources')
    find('Search books')


errors = 'couldn.t reach|browser verification|sign in or renew|unexpected response|could not provide|temporarily limited|import failed'


def main():
    launch()
    find(r'\bComplete\b', tap=True, timeout=35, required=False)
    books()
    photo('start')
    press('Update adapter')
    note('Independent adapter update', find('Adapter updated|Adapter is current|Update unavailable'))
    press('Import test EPUB')
    result = find('Ready offline|'+errors)
    photo('control')
    note('Local control', result)
    if 'ready offline' not in result.lower():
        raise RuntimeError('Control import failed')

    # Verify the local import survives process death, with network disabled.
    reader_error = None
    adb('shell', 'am', 'force-stop', APP)
    adb('shell', 'cmd', 'connectivity', 'airplane-mode', 'enable')
    try:
        launch()
        books()
        note('Adapter after restart', find(r'Adapter v\d+'))
        press('Open imported book')
        find('The Harbor Map')
        photo('library')
        press(r'\bDawn\b')
        find(r'^\s*Got it\s*$', tap=True, timeout=8, required=False)
        find('first fishing boat|empty pier|عادت السفينة')
        photo('reader')
        note('Offline reader', 'Control chapter visible after process restart')
    except RuntimeError as exc:
        photo('offline-error')
        reader_error = exc
        note('Offline reader', str(exc))
    finally:
        adb('shell', 'cmd', 'connectivity', 'airplane-mode', 'disable')

    adb('shell', 'am', 'force-stop', APP)
    time.sleep(4)
    launch()
    books()
    press('Check Austen edition')
    detail = find('Download & import|no confirmed EPUB|'+errors, timeout=55, required=False)
    photo('edition')
    note('Live edition', detail or 'No conclusive response')
    # Only the explicitly authorized Gutenberg edition, never an arbitrary search hit.
    if 'download & import' in detail.lower() and find('Pride and Prejudice', timeout=5, required=False) and find('Austen', timeout=5, required=False):
        press('Download & import')
        note('Live anonymous acquisition', find('Ready offline|'+errors, timeout=100, required=False) or 'Unverified')
        photo('acquisition')
    else:
        note('Live anonymous acquisition', 'Skipped without confirmed EPUB metadata')
    if find('Back to results', tap=True, timeout=4, required=False):
        time.sleep(1)
    press('Search books')
    note('Live anonymous query', find('Results ·|No matching|'+errors, timeout=55, required=False) or 'Unverified')
    photo('search')
    if reader_error:
        raise reader_error


try:
    main()
except Exception:
    photo('failure')
    print([t.strip()[:90] for t, _ in screen() if t.strip()][:30])
    raise
