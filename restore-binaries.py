#!/usr/bin/env python3
"""把目录下所有 <name>.b64 解码回 <name>（GitHub 文本仓存二进制的还原工具）。
用法: python3 restore-binaries.py [目录，默认当前目录]
解码后保留 .b64 文件不删，核对无误后可自行清理。"""
import base64, os, sys
root = sys.argv[1] if len(sys.argv) > 1 else '.'
n = 0
for dp, dn, fn in os.walk(root):
    for f in fn:
        if f.endswith('.b64'):
            src = os.path.join(dp, f)
            dst = src[:-4]
            data = base64.b64decode(open(src).read())
            open(dst, 'wb').write(data)
            n += 1
            print(f'{dst}  {len(data)} bytes')
print(f'共还原 {n} 个二进制文件')
