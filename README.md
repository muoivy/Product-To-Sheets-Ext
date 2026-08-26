# Product To Google Sheets v1.2.4

Chrome Extension MV3 de lay du lieu san pham tu Amazon, Instacart va Walmart, sau do gui sang Google Sheets bang Google Apps Script.

v1.2.4 ke thua v1.2.3 va sua rieng logic Product Image cua Instacart: unwrap URL `image-server` co placeholder kich thuoc ve URL CDN goc truoc khi gui sang Google Sheets. Amazon, Walmart, append-only/gapless mode, Source validation va Apps Script giu nguyen.

## Retailer duoc ho tro

- Amazon.com
- Instacart.com
- Walmart.com product pages dang `/ip/.../<itemId>` hoac `/ip/<itemId>`

## Du lieu gui sang Sheets

```txt
Source | Product Link | TRADEMARK | Variation | Cost | Product Image
```

Extension khong get, khong gui va khong ghi SKU.

## Instacart v1.2.4 - Product Image fix

Instacart co the tra ve anh placeholder dang:

```txt
https://d1s8987jlndkbs.cloudfront.net/assets/missing-item-....png
```

Day khong phai anh san pham. v1.2.2 xem URL nay la anh PNG hop le va co the ghi nham vao Sheet.

v1.2.3 thay doi nhu sau:

1. Loai bo anh placeholder/missing-item/no-image/default-image truoc khi chon anh.
2. Neu JSON-LD co anh that, van uu tien anh JSON-LD.
3. Neu JSON-LD chi co placeholder, tim image trong embedded app state gan dung Product ID hien tai.
4. Neu app state khong co anh, fallback sang anh product/main DOM cua trang.
5. Ho tro `src`, `currentSrc`, `data-src`, `data-lazy-src`, `srcset` va `data-srcset`.
6. Uu tien URL co dau hieu `product-image`; han che chon logo/icon/asset khong lien quan.
7. Neu chi con placeholder va khong tim thay anh that, tra Product Image rong + warning thay vi ghi anh sai.
8. Cho phep CDN image URL khong co file extension neu URL co dau hieu la anh Instacart/product-image.
9. Neu Instacart tra URL proxy dang `https://www.instacart.com/image-server/{width=}x{height=}/.../<cdn-host>/...jpg`, tu dong tach ve URL CDN goc de Google Sheets `=IMAGE()` tai anh on dinh.

Trang bao loi mau:

```txt
https://www.instacart.com/products/92160371-marketside-chicken-sausage-gumbo-deli-soup-16-oz?retailerSlug=walmart
```

Placeholder da duoc test truc tiep trong fixture:

```txt
https://d1s8987jlndkbs.cloudfront.net/assets/missing-item-4bbe82b8555e4d1c12626fd482cb2409713e8e30835645ff3650ef66a725d03c.png
```

Vi du URL proxy duoc xu ly trong v1.2.4:

```txt
https://www.instacart.com/image-server/{width=}x{height=}/filters:fill(FFFFFF,true):format(webp):quality(80)/d2lnr5mha7bycj.cloudfront.net/product-image/file/large_b1a40ae3-c8aa-495e-abb3-7da8298da106.jpeg
```

Se duoc chuan hoa thanh:

```txt
https://d2lnr5mha7bycj.cloudfront.net/product-image/file/large_b1a40ae3-c8aa-495e-abb3-7da8298da106.jpeg
```

## Walmart v1.2.2 rule duoc giu nguyen

Walmart scraper nam rieng tai:

```txt
scrapers/walmart.js
```

Cost:

- Co `wasPrice`/gia gach ngang cao hon current price -> lay gia truoc giam.
- Khong co gia truoc giam -> lay current price.

## Append-only / gapless mode

Moi lan bam `Get Product`:

- Khong tim product trung theo Link.
- Khong update dong cu.
- Cho phep cung mot Product Link xuat hien o nhieu listing.
- Tim dong trong hop le som nhat tu tren xuong de lap cac khoang trong.
- Dropdown/data validation rong khong duoc tinh la du lieu.
- `LockService` ngan hai request dong thoi ghi cung mot dong.

## Chieu cao dong anh

Khi Product Image duoc ghi bang `=IMAGE(...)`, Apps Script giu:

```js
sheet.setRowHeight(rowIndex, 75);
```

## Google Apps Script

Code.gs cua v1.2.4 khong thay doi so voi v1.2.3.

Chi can mot Apps Script/Web App deployment cho tat ca may tinh neu cac extension dung cung Web App URL.

Sua:

```js
const SPREADSHEET_ID = "PASTE_YOUR_SPREADSHEET_ID_HERE";
const SHEET_NAME = "Listing Product";
```

Sau do:

```txt
Deploy -> Manage deployments -> Edit -> New version -> Deploy
```

## Source dropdown trong Sheet

Logic tu bo sung `Walmart` vao data validation cua o Source duoc giu nguyen tu v1.2.1.

## Cai extension

1. Giai nen ZIP.
2. Mo `chrome://extensions`.
3. Bat Developer mode.
4. Load unpacked thu muc v1.2.4.
5. Dam bao `config.json` chua dung Google Apps Script Web App URL.

## Tests

```bash
npm test
```

Bao gom:

- Walmart scraper / sale price.
- Instacart missing-image placeholder rejection + real-image fallback + image-server proxy unwrap.
- Source validation.
- Apps Script HTML error parser.
