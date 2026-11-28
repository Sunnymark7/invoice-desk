"""Derive installer-only assets; leave the existing software icon unchanged."""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

root = Path(__file__).resolve().parent.parent
brand = Image.open(root / 'dist/assets/yuansi-brand.png').convert('RGBA')
symbol = brand.crop((0, 0, brand.height, brand.height))
assets = root / 'src-tauri/installer'
assets.mkdir(parents=True, exist_ok=True)
def font(size, chinese=False):
    return ImageFont.truetype('C:/Windows/Fonts/msyh.ttc' if chinese else 'C:/Windows/Fonts/segoeuib.ttf', size)
def centered(draw, text, y, size, chinese=False):
    f = font(size, chinese)
    box = draw.textbbox((0,0), text, font=f)
    draw.text(((164-(box[2]-box[0]))/2,y), text, font=f, fill=(24,91,80))

sidebar = Image.new('RGB', (164,314))
draw = ImageDraw.Draw(sidebar)
for y in range(314):
    t = y/313
    draw.line((0,y,164,y), fill=tuple(round(a+(b-a)*t) for a,b in zip((242,251,250),(214,240,229))))
sidebar.paste(symbol.resize((108,108),Image.Resampling.LANCZOS),(28,48),symbol.resize((108,108),Image.Resampling.LANCZOS))
centered(draw,'Ysneuro',181,22)
centered(draw,'票据台',220,21,True)
centered(draw,'本地票据整理',264,12,True)
sidebar.save(assets / 'sidebar.bmp')
header = Image.new('RGB',(150,57),'white')
logo=symbol.resize((40,40),Image.Resampling.LANCZOS)
header.paste(logo,(5,8),logo)
ImageDraw.Draw(header).text((53,15),'Ysneuro',font=font(19),fill=(20,110,97))
header.save(assets / 'header.bmp')

icon=Image.new('RGBA',(256,256),(0,0,0,0))
ImageDraw.Draw(icon).rounded_rectangle((0,0,255,255),radius=52,fill=(239,250,247,255))
logo=symbol.resize((188,188),Image.Resampling.LANCZOS)
icon.alpha_composite(logo,(34,34))
icon.save(assets/'installer.ico',sizes=[(16,16),(32,32),(48,48),(64,64),(128,128),(256,256)])
print('Built Ysneuro installer artwork; software icons unchanged')
