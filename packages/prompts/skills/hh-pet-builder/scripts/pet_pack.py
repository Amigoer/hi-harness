#!/usr/bin/env python3
"""Standalone hi harness pet exchange tooling. No hi harness service or repository required."""
import argparse
import base64
import json
from pathlib import Path
import re
import struct
import zlib
import zipfile

ACTIONS = ('idle', 'working', 'waiting', 'failed', 'review', 'greet', 'dragLeft', 'dragRight')


def require(condition, message):
    if not condition:
        raise ValueError(message)


def integer(value, low, high):
    return type(value) is int and low <= value <= high


def manifest(root, partial=False):
    path = root / 'pet.json'
    require(not path.is_symlink() and path.stat().st_size <= 65536, 'Invalid manifest file')
    m = json.loads(path.read_text(encoding='utf-8'))
    require(set(m) <= {'id', 'kind', 'version', 'contractVersion', 'implementation', 'name', 'description', 'localization', 'pet'}, 'Unknown manifest field')
    require(re.fullmatch(r'[a-z][a-z0-9-]{0,63}', m['id']), 'Invalid ID')
    require(re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}', m['version']), 'Invalid version')
    require(m['kind'] == 'pet' and type(m['contractVersion']) is int and m['contractVersion'] == 1, 'Invalid contract')
    require(m['implementation'] in ('implemented', 'experimental'), 'Invalid implementation')
    require(isinstance(m['name'], str) and 1 <= len(m['name']) <= 100, 'Invalid name')
    if 'description' in m:
        require(isinstance(m['description'], str) and len(m['description']) <= 1000, 'Invalid description')
    if 'localization' in m:
        localization = m['localization']
        require(isinstance(localization, dict) and set(localization) <= {'defaultLocale', 'translations'}, 'Invalid localization')
        tag = r'[a-z]{2,8}(?:-[a-zA-Z0-9]{1,8})*'
        default_locale = localization.get('defaultLocale')
        require(isinstance(default_locale, str) and len(default_locale) <= 64 and re.fullmatch(tag, default_locale), 'Invalid default locale')
        translations = localization.get('translations', {})
        require(isinstance(translations, dict), 'Invalid translations')
        for locale, copy in translations.items():
            require(len(locale) <= 64 and re.fullmatch(tag, locale), 'Invalid translation locale')
            require(isinstance(copy, dict) and set(copy) <= {'name', 'description'}, 'Invalid translated fields')
            for key, text in copy.items():
                require(isinstance(text, str) and len(text) <= (100 if key == 'name' else 1000), 'Invalid translated text')
    p = m['pet']
    require(set(p) <= {'schemaVersion', 'renderer', 'atlas', 'columns', 'rows', 'frameWidth', 'frameHeight', 'posterFrame', 'clips', 'lookDirections', 'lookForward'}, 'Unknown pet field')
    require(type(p['schemaVersion']) is int and p['schemaVersion'] == 1 and p['renderer'] == 'sprite-sheet', 'Invalid renderer')
    require(re.fullmatch(r'assets/[a-zA-Z0-9_-]+\.png', p['atlas']), 'Invalid atlas path')
    for name in ('columns', 'rows'):
        require(integer(p[name], 1, 256), 'Invalid grid')
    for name in ('frameWidth', 'frameHeight'):
        require(integer(p[name], 1, 4096), 'Invalid frame dimensions')
    count = p['columns'] * p['rows']
    require(count <= 256 and count * p['frameWidth'] * p['frameHeight'] <= 16000000, 'Atlas exceeds limits')
    require(integer(p['posterFrame'], 0, count - 1), 'Invalid poster')
    if 'lookForward' in p:
        forward = p['lookForward']
        if isinstance(forward, str):
            require(forward != p['atlas'] and re.fullmatch(r'assets/[a-zA-Z0-9_-]+[.](png|gif)', forward), 'Invalid forward image path')
            require((count + 1) * p['frameWidth'] * p['frameHeight'] <= 16000000, 'Pixel budget exceeded')
        else:
            require(integer(forward, 0, count - 1), 'Invalid forward look frame')
    actions = set(p['clips'])
    required_actions = set(ACTIONS)
    require(actions and actions <= required_actions | {'sleeping'}, 'Unknown or missing action')
    require(partial or required_actions <= actions, 'Delivery requires all eight base actions')
    for clip in p['clips'].values():
        require(set(clip) == {'frames', 'durationsMs'}, 'Invalid clip fields')
        frames, times = clip['frames'], clip['durationsMs']
        require(isinstance(frames, list) and isinstance(times, list) and 1 <= len(frames) <= 64 and len(frames) == len(times), 'Invalid clip length')
        require(all(integer(f, 0, count - 1) for f in frames), 'Frame index out of bounds')
        require(all(integer(t, 16, 2000) for t in times) and sum(times) <= 5000, 'Invalid duration')
    if 'lookDirections' in p:
        require(isinstance(p['lookDirections'], list) and len(p['lookDirections']) == 16 and all(integer(f, 0, count - 1) for f in p['lookDirections']), 'Invalid look directions')
    return m


def validate(root, partial=False):
    m = manifest(root, partial)
    p = m['pet']
    paths = [p['atlas']]
    if isinstance(p.get('lookForward'), str):
        paths.append(p['lookForward'])
    assets = {}
    size = 0
    for name in paths:
        path = root / name
        require(not path.is_symlink() and not path.parent.is_symlink(), 'Linked assets not allowed')
        size += path.stat().st_size
        require(size <= 8 * 1024 * 1024, 'Assets exceed 8 MiB')
        data = path.read_bytes()
        if name.endswith('.gif'):
            validate_gif(data, p['frameWidth'], p['frameHeight'], None)
        else:
            columns, rows = (p['columns'], p['rows']) if name == p['atlas'] else (1, 1)
            validate_png(data, columns * p['frameWidth'], rows * p['frameHeight'])
        assets[name] = data
    return m, assets


def validate_png(data, width, height):
    require(data[:8] == b'\x89PNG\r\n\x1a\n', 'Not PNG')
    offset, chunks, header, ended = 8, [], None, False
    while offset + 12 <= len(data):
        size = struct.unpack_from('>I', data, offset)[0]
        require(offset + size + 12 <= len(data), 'Truncated PNG')
        kind = data[offset + 4:offset + 8]
        payload = data[offset + 8:offset + 8 + size]
        require(zlib.crc32(kind + payload) == struct.unpack_from('>I', data, offset + 8 + size)[0], 'PNG CRC mismatch')
        require(kind != b'acTL', 'APNG not supported')
        if kind == b'IHDR':
            require(offset == 8 and size == 13, 'Invalid PNG header')
            header = struct.unpack('>IIBBBBB', payload)
        elif kind == b'IDAT':
            chunks.append(payload)
        offset += size + 12
        if kind == b'IEND':
            ended = size == 0 and offset == len(data)
            break
    require(ended and header and chunks, 'Incomplete PNG')
    w, h, depth, color, compression, filtering, interlace = header
    require(w == width and h == height, 'PNG/grid dimensions differ')
    require(depth == 8 and color in (2, 6) and (compression, filtering, interlace) == (0, 0, 0), 'PNG must be non-interlaced 8-bit RGB/RGBA')
    stride = w * (4 if color == 6 else 3) + 1
    decoder = zlib.decompressobj()
    pixels = decoder.decompress(b''.join(chunks), stride * h + 1)
    require(len(pixels) == stride * h and decoder.eof and not decoder.unused_data, 'Invalid PNG pixel stream')
    require(all(pixels[row * stride] <= 4 for row in range(h)), 'Invalid PNG filter')


def validate_gif(data, width, height, frames):
    require(data[:6] in (b'GIF87a', b'GIF89a') and len(data) >= 14, 'Invalid GIF header')
    require(struct.unpack_from('<HH', data, 6) == (width, height), 'GIF dimensions differ')
    def colors(flags):
        return 2 << (flags & 7) if flags & 128 else 0
    limit = frames if frames is not None else min(256, 16_000_000 // (width * height))
    palette = colors(data[10])
    offset = 13 + palette * 3
    blocks = count = 0
    def take(n):
        nonlocal offset
        require(offset + n <= len(data), 'Truncated GIF')
        start = offset
        offset += n
        return memoryview(data)[start:offset]
    def sections():
        nonlocal blocks
        parts = []
        while True:
            size = take(1)[0]
            if not size:
                return b''.join(parts)
            blocks += 1
            require(blocks <= 65536, 'Too many GIF blocks')
            parts.append(take(size))
    while offset < len(data):
        tag = take(1)[0]
        if tag == 0x3b:
            require(count > 0 and (frames is None or count == frames) and offset == len(data), 'GIF frame count or trailer differs')
            return
        if tag == 0x21:
            label = take(1)[0]
            if label == 0xf9:
                control = take(6)
                require(control[0] == 4 and control[1] >> 2 <= 3 and control[5] == 0, 'Invalid GIF control')
            elif label == 0xff:
                require(take(12)[0] == 11, 'Invalid GIF extension')
                sections()
            else:
                require(label == 0xfe, 'Unsupported GIF extension')
                sections()
            continue
        count += 1
        require(tag == 0x2c and count <= limit, 'Unexpected GIF image')
        x, y, w, h, flags = struct.unpack('<HHHHB', take(9))
        require(w > 0 and h > 0 and x + w <= width and y + h <= height and not flags & 24, 'Invalid GIF rectangle')
        local = colors(flags)
        require(local or palette, 'Missing GIF palette')
        take(local * 3)
        minimum = take(1)[0]
        require(2 <= minimum <= 8, 'Invalid GIF code width')
        compressed = sections()
        clear = 1 << minimum
        end = clear + 1
        lengths = [1] * clear + [0] * (4096 - clear)
        bits, available, previous = minimum + 1, end + 1, 0
        bit = pixels = 0
        while bit + bits <= len(compressed) * 8:
            pos = bit // 8
            word = int.from_bytes(compressed[pos:pos+3], 'little')
            code = word >> (bit % 8) & ((1 << bits) - 1)
            bit += bits
            if code == clear:
                bits, available, previous = minimum + 1, end + 1, 0
                continue
            if code == end:
                require(pixels == w * h, 'Invalid GIF pixel count')
                break
            require(code <= available and (previous or code < clear) and (code >= clear or code < (local or palette)), 'Invalid GIF code')
            size = previous + 1 if code == available else lengths[code]
            pixels += size
            require(pixels <= w * h, 'GIF exceeds declared size')
            if previous and available < 4096:
                lengths[available] = previous + 1
                available += 1
                if available == 1 << bits and bits < 12:
                    bits += 1
            previous = size
        else:
            raise ValueError('Missing GIF end code')
    raise ValueError('Missing GIF trailer')


def assemble(root, frames, partial=False):
    from PIL import Image
    m = manifest(root, partial)
    p = m['pet']
    atlas = Image.new('RGBA', (p['columns'] * p['frameWidth'], p['rows'] * p['frameHeight']))
    for i in range(p['columns'] * p['rows']):
        with Image.open(frames / f'{i:03}.png') as frame:
            require(frame.size == (p['frameWidth'], p['frameHeight']), f'Frame {i} dimensions differ')
            atlas.paste(frame.convert('RGBA'), ((i % p['columns']) * p['frameWidth'], (i // p['columns']) * p['frameHeight']))
    asset = root / p['atlas']
    require(not asset.is_symlink() and not asset.parent.is_symlink(), 'Linked assets not allowed')
    asset.parent.mkdir(parents=True, exist_ok=True)
    atlas.save(asset)
    validate(root, partial)


def preview(root, output, partial=False):
    m, assets = validate(root, partial)
    # JSON is embedded as base64, so user-controlled names cannot terminate script elements.
    encoded = base64.b64encode(json.dumps(m).encode()).decode()
    page = '''<!doctype html><meta charset="utf-8"><title>Pet preview</title>
<style>body{font:16px system-ui;padding:24px}canvas{max-width:100%;border:1px solid #999}button,select{margin:8px;padding:8px}</style>
<h1 id="name"></h1><select id="action" aria-label="动作"></select>
<select id="scale" aria-label="缩放"><option value="0.25">25%</option><option value="1" selected>100%</option><option value="2.5">250%</option><option value="5">500%</option></select>
<select id="look" aria-label="注视方向"><option value="">播放动作</option></select><button id="pause">暂停</button><button id="step">下一帧</button><span id="frame"></span><button id="bg">切换背景</button><p>逐动作检查角色一致性、循环与透明边缘；此预览不代表宿主已验收。</p><canvas id="view"></canvas><img id="forwardImage" alt="" hidden>
<script>
const m=JSON.parse(new TextDecoder().decode(Uint8Array.from(atob('MANIFEST'),c=>c.charCodeAt(0)))),p=m.pet;
document.getElementById('name').textContent=m.name;
const action=document.getElementById('action'),scale=document.getElementById('scale'),canvas=document.getElementById('view'),ctx=canvas.getContext('2d');
for(const name of Object.keys(p.clips)){const o=document.createElement('option');o.value=name;o.textContent=name;action.append(o);}
const look=document.getElementById('look');
for(const [i,f] of (p.lookDirections||[]).entries()){const o=document.createElement('option');o.value=f;o.textContent=`${i*22.5}°`;look.append(o);}
if(p.lookForward!==undefined){
  const option=document.createElement('option');
  option.value='forward';
  option.textContent='正前方';
  look.append(option);
}
look.hidden=!p.lookDirections && p.lookForward===undefined;
let start=performance.now(),dark=false,paused=false,elapsed=0;
document.getElementById('pause').onclick=()=>{if(!paused)elapsed=performance.now()-start;else start=performance.now()-elapsed;paused=!paused;document.getElementById('pause').textContent=paused?'播放':'暂停';};
document.getElementById('step').onclick=()=>{const c=p.clips[action.value],total=c.durationsMs.reduce((a,b)=>a+b,0);let t=(paused?elapsed:performance.now()-start)%total,i=0;while(t>=c.durationsMs[i])t-=c.durationsMs[i++];elapsed=c.durationsMs.slice(0,i+1).reduce((a,b)=>a+b,0)%total;paused=true;look.value='';document.getElementById('pause').textContent='播放';};
action.onchange=()=>{start=performance.now();elapsed=0;look.value='';};document.getElementById('bg').onclick=()=>dark=!dark;
const img=new Image();img.src='data:image/png;base64,ATLAS_BASE64';
const forwardImage=document.getElementById('forwardImage');
const forwardSource='FORWARD_SOURCE';

function draw(now){const clip=p.clips[action.value],total=clip.durationsMs.reduce((a,b)=>a+b,0);let t=(paused?elapsed:now-start)%total,i=0;while(t>=clip.durationsMs[i])t-=clip.durationsMs[i++];const standalone=look.value==='forward' && typeof p.lookForward==='string';
canvas.hidden=standalone;
forwardImage.hidden=!standalone;
if(standalone){
  if(forwardImage.getAttribute('src')!==forwardSource)forwardImage.src=forwardSource;
  forwardImage.width=Math.round(p.frameWidth*Number(scale.value));
  forwardImage.style.background=dark?'#222':'#eee';
  document.getElementById('frame').textContent=p.lookForward;
  requestAnimationFrame(draw);
  return;
}
forwardImage.removeAttribute('src');
const f=look.value==='forward'?p.lookForward:look.value===''?clip.frames[i]:Number(look.value);document.getElementById('frame').textContent=`帧 ${f}`;canvas.width=Math.round(p.frameWidth*Number(scale.value));canvas.height=Math.round(p.frameHeight*Number(scale.value));ctx.fillStyle=dark?'#222':'#eee';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(img,(f%p.columns)*p.frameWidth,Math.floor(f/p.columns)*p.frameHeight,p.frameWidth,p.frameHeight,0,0,canvas.width,canvas.height);requestAnimationFrame(draw);}img.onload=()=>requestAnimationFrame(draw);
</script>'''
    atlas_png = base64.b64encode(assets[m['pet']['atlas']]).decode()
    forward = m['pet'].get('lookForward')
    forward_source = ''
    if isinstance(forward, str):
        forward_source = 'data:image/' + forward.rsplit('.', 1)[1] + ';base64,' + base64.b64encode(assets[forward]).decode()
    output.write_text(page.replace('MANIFEST', encoded).replace('ATLAS_BASE64', atlas_png).replace('FORWARD_SOURCE', forward_source), encoding='utf-8')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=['styles', 'assemble', 'validate', 'preview', 'pack'])
    parser.add_argument('root', nargs='?', type=Path)
    parser.add_argument('target', nargs='?', type=Path)
    parser.add_argument('--partial', action='store_true', help='Allow incomplete actions for assemble/preview only')
    args = parser.parse_args()
    require(not args.partial or args.command in ('assemble', 'preview'), '--partial is only for trial assembly/preview')
    if args.command == 'styles':
        for path in sorted((Path(__file__).resolve().parent.parent / 'references/styles').glob('*.md')):
            lines = path.read_text(encoding='utf-8').splitlines()
            print(f'{path.stem}: {lines[0].lstrip("# ")} — {next((s for s in lines[1:] if s.strip()), "")}')
        return
    require(args.root is not None, 'Package directory required')
    if args.command == 'assemble':
        require(args.target is not None, 'Frames directory required')
        assemble(args.root, args.target, args.partial)
    elif args.command == 'preview':
        require(args.target is not None, 'HTML output path required')
        preview(args.root, args.target, args.partial)
    else:
        m, assets = validate(args.root)
        if args.command == 'pack':
            require(args.target is not None and args.target.resolve() not in [(args.root / 'pet.json').resolve(), *[(args.root / name).resolve() for name in assets]], 'Separate ZIP output path required')
            with zipfile.ZipFile(args.target, 'w', compression=zipfile.ZIP_STORED) as archive:
                archive.writestr('pet.json', json.dumps(m, ensure_ascii=False, indent=2))
                for name, data in assets.items():
                    archive.writestr(name, data)
    print('Format validated. Visual quality and host behavior require separate inspection.')


if __name__ == '__main__':
    try:
        main()
    except (ValueError, KeyError, TypeError, OSError, ImportError, zlib.error, struct.error) as error:
        raise SystemExit(str(error))
