"""Makes FAKE look-alike documents for testing the photo reader. All names and numbers are made up.
Run: python3 tests/fixtures/ocr/make-docs.py  (needs Pillow and the DejaVu / Liberation fonts)."""
import os, random
from PIL import Image, ImageDraw, ImageFont, ImageFilter

OUT = os.path.dirname(os.path.abspath(__file__))
F = "/usr/share/fonts/truetype/"
def font(name, size): return ImageFont.truetype(F + name, size)
SANS, BOLD, SERIF, MONO = "liberation/LiberationSans-Regular.ttf", "liberation/LiberationSans-Bold.ttf", "dejavu/DejaVuSerif.ttf", "dejavu/DejaVuSansMono.ttf"

def page(w=1700, h=1100):
    im = Image.new("RGB", (w, h), (250, 248, 240))
    return im, ImageDraw.Draw(im)

def rows(d, x, y, items, f, gap=56, vx=520):
    for k, v in items:
        d.text((x, y), k, font=f, fill=(40, 40, 40))
        d.text((x + vx, y), v, font=f, fill=(10, 10, 10))
        y += gap
    return y

def bdo():
    im, d = page()
    d.rectangle([40, 40, 1660, 1060], outline=(30, 60, 140), width=6)
    d.text((90, 80), "BDO Unibank, Inc.", font=font(BOLD, 54), fill=(20, 50, 140))
    d.text((90, 160), "CERTIFICATE OF TIME DEPOSIT", font=font(BOLD, 44), fill=(20, 20, 20))
    rows(d, 90, 270, [
        ("Branch:", "Makati - Ayala Avenue"),
        ("Certificate No.:", "0012-3456-7890"),
        ("Account Name:", "JUAN P. SAMPLE"),
        ("Principal Amount:", "PHP 1,000,000.00"),
        ("Interest Rate:", "5.500% p.a."),
        ("Term:", "365 days"),
        ("Date of Placement:", "March 5, 2026"),
        ("Maturity Date:", "March 5, 2027"),
    ], font(SANS, 38), gap=78)
    d.text((90, 960), "This certificate is non-negotiable. Interest is subject to 20% final tax.", font=font(SANS, 28), fill=(80, 80, 80))
    return im

def rcbc():
    im, d = page()
    d.text((80, 70), "RCBC", font=font(BOLD, 72), fill=(0, 70, 150))
    d.text((80, 160), "Rizal Commercial Banking Corporation - Ortigas Center Branch", font=font(SANS, 32), fill=(30, 30, 30))
    d.text((80, 240), "TIME DEPOSIT CERTIFICATE", font=font(BOLD, 44), fill=(20, 20, 20))
    f, fb = font(SANS, 30), font(BOLD, 36)
    cols = [80, 620, 1160]
    for (lab, val), x in zip([("CTD No.", "RC-778812-04"), ("Amount", "PHP 500,000.00"), ("Interest Rate", "4.250 %")], cols):
        d.text((x, 360), lab, font=f, fill=(90, 90, 90)); d.text((x, 410), val, font=fb, fill=(0, 0, 0))
    for (lab, val), x in zip([("Issue Date", "03/05/2026"), ("Maturity Date", "09/05/2026"), ("Term", "6 months")], cols):
        d.text((x, 540), lab, font=f, fill=(90, 90, 90)); d.text((x, 590), val, font=fb, fill=(0, 0, 0))
    d.text((80, 760), "Depositor: MARIA L. SAMPLE", font=f, fill=(20, 20, 20))
    return im

def metrobank():
    im, d = page()
    d.text((80, 70), "Metropolitan Bank & Trust Company", font=font(SERIF, 50), fill=(20, 40, 110))
    d.text((80, 150), "Metrobank - Makati Main Branch", font=font(SANS, 32), fill=(40, 40, 40))
    d.text((80, 230), "TIME DEPOSIT CONFIRMATION", font=font(BOLD, 42), fill=(20, 20, 20))
    rows(d, 80, 340, [
        ("Account No.", "123-7-12345678-9"),
        ("Currency", "USD"),
        ("Placement Amount", "USD 20,000.00"),
        ("Rate", "3.75% per annum"),
        ("Period", "From 15-Jan-2026 to 14-Jul-2026"),
        ("Tenor", "180 days"),
    ], font(SANS, 36), gap=80, vx=480)
    return im

def taxdec():
    im, d = page(1700, 1250)
    d.text((420, 60), "Republic of the Philippines", font=font(SERIF, 32), fill=(0, 0, 0))
    d.text((360, 110), "OFFICE OF THE CITY ASSESSOR", font=font(BOLD, 38), fill=(0, 0, 0))
    d.text((330, 180), "TAX DECLARATION OF REAL PROPERTY", font=font(BOLD, 42), fill=(0, 0, 0))
    y = rows(d, 80, 290, [
        ("ARP No.:", "24-0012-00345"),
        ("PIN:", "028-12-003-04-005"),
        ("Location of Property:", "Brgy. San Antonio, Makati City"),
        ("Lot Area:", "250 sq m"),
        ("Effectivity:", "2026"),
    ], font(SANS, 34), gap=66, vx=560)
    f = font(MONO, 30)
    d.text((80, y + 40), "Kind      Area      Market Value    Assessed Value", font=f, fill=(0, 0, 0))
    d.text((80, y + 90), "Land      250 sqm   5,000,000.00    1,000,000.00", font=f, fill=(0, 0, 0))
    d.text((80, y + 140), "TOTAL               5,000,000.00    1,000,000.00", font=f, fill=(0, 0, 0))
    return im

def receipt():
    im, d = page(1200, 1500)
    d.text((300, 60), "OFFICIAL RECEIPT", font=font(BOLD, 52), fill=(0, 0, 0))
    d.text((300, 130), "Real Property Tax - Form No. 56", font=font(SANS, 34), fill=(0, 0, 0))
    d.text((120, 200), "Office of the City Treasurer, Makati City", font=font(SANS, 30), fill=(0, 0, 0))
    rows(d, 120, 300, [
        ("O.R. No.", "1234567"),
        ("Date", "January 20, 2026"),
        ("For the year", "2026"),
        ("TD No.", "24-0012-00345"),
        ("Basic", "10,000.00"),
        ("SEF", "10,000.00"),
        ("Total Amount Paid", "P 20,000.00"),
    ], font(SANS, 36), gap=86, vx=460)
    return im

def photo(im, seed=3):
    """Makes a scan look like a phone photo: a slight tilt, uneven light, blur and grain."""
    random.seed(seed)
    w, h = im.size
    big = Image.new("RGB", (w + 200, h + 200), (120, 110, 100))
    big.paste(im, (100, 100))
    big = big.rotate(2.2, resample=Image.BICUBIC, fillcolor=(120, 110, 100))
    shade = Image.linear_gradient("L").resize(big.size).rotate(30)
    big = Image.composite(big, Image.eval(big, lambda v: int(v * 0.8)), shade)
    big = big.filter(ImageFilter.GaussianBlur(1.1))
    px = big.load()
    for _ in range(25000):
        x, y = random.randrange(big.size[0]), random.randrange(big.size[1])
        r, g, b = px[x, y]; n = random.randint(-25, 25)
        px[x, y] = (max(0, min(255, r + n)), max(0, min(255, g + n)), max(0, min(255, b + n)))
    return big.resize((int(big.size[0] * 0.75), int(big.size[1] * 0.75)))

docs = {"bdo-td": bdo(), "rcbc-td": rcbc(), "metrobank-td": metrobank(), "tax-declaration": taxdec(), "rpt-receipt": receipt()}
for name, im in docs.items():
    im.save(os.path.join(OUT, name + ".png"), optimize=True)
photo(docs["bdo-td"]).save(os.path.join(OUT, "bdo-td-photo.jpg"), quality=82)
photo(docs["rpt-receipt"], 5).save(os.path.join(OUT, "rpt-receipt-photo.jpg"), quality=82)
print("ok")
