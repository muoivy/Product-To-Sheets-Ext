# Product To Google Sheets v1.1.3

Chrome Extension MV3 de lay du lieu san pham tu Amazon/Instacart va gui sang Google Sheets bang Google Apps Script.

## Du lieu gui sang Sheets

```txt
Source | Product Link | TRADEMARK | Variants | Cost | Product Image
```

Extension khong get, khong gui va khong ghi SKU. Neu Sheet cu van con cot SKU/SKU ID, script chi dung cac cot do de nhan biet mot dong cu dang co du lieu; extension khong ghi gia tri moi vao do.

## Cach chon dong ghi trong v1.1.3

Moi lan bam `Get Product`, script se tim lai tu dong du lieu dau tien va ghi vao **dong trong som nhat**, khong luu con tro dong trong Script Properties.

Dieu nay khac v1.1.2:

- Khong bat dau tu mot vi tri da ghi nho.
- Khong bo qua cac dong trong nam phia tren.
- Neu giua hai san pham co 3 dong trong, lan Get tiep theo se ghi vao dong trong dau tien cua khoang do.
- Hai request dong thoi van duoc xu ly lan luot bang `LockService`, nen khong ghi trung cung mot dong.

Mot dong duoc xem la dang su dung neu:

- Co gia tri nhap that tai bat ky cot nao, ke ca Goods ID, Source, title, dropdown da chon, v.v.; hoac
- Co cong thuc dang hien thi du lieu tai cot nhan dien listing nhu Source, Goods ID, SKU ID, Product Link hoac SKU.

Mot dong van duoc xem la co the ghi neu:

- Chi co dropdown/data validation rong.
- Hoan toan trong.
- Chi co cong thuc template tai cac cot khac va khong co du lieu listing that.

Vi du:

```txt
Dong 304: co Source/Goods ID  -> bo qua
Dong 305: co Goods ID         -> bo qua
Dong 306: trong               -> ghi vao dong 306
Dong 307: trong               -> lan Get sau ghi vao dong 307
```

Neu dang co khoang trong giua hai san pham, cac lan Get tiep theo se tu dong lap cac dong trong tu tren xuong duoi.

## Vi sao v1.1.2 co the tao khoang trong

v1.1.2 luu dong tiep theo vao Script Properties de tang toc. Khi Sheet bi chen/xoa/sap xep dong, hoac mot so dong duoc xoa du lieu sau do, con tro co the nam phia duoi khoang trong va script khong quay lai kiem tra cac dong ben tren.

v1.1.3 bo hoan toan con tro nay. Script quet theo khoi 1000 dong va dung ngay khi tim thay dong co the ghi dau tien. Neu khu vuc du lieu hien tai chi den vai tram hoac vai nghin dong, thao tac van nhanh va khong bi anh huong boi dropdown/formula keo xuong hang 50000.

## Kiem tra mot dong bi bo qua

Neu mot dong trong bang mat nhung script van bo qua, co the chay thu cong ham sau trong Apps Script:

```js
inspectDataRow(306)
```

Doi `306` thanh so dong can kiem tra. Execution log se cho biet cot nao dang co gia tri that lam dong do bi xem la dang su dung.

## Ham reset cu

v1.1.3 khong con dung con tro. Hai ham cu van duoc giu de tuong thich va chi xoa Script Properties cu neu co:

```js
resetNextDataRowPointer
resetNextProductRowPointer
```

Khong can chay cac ham nay trong su dung binh thuong.

## Cau hinh Code.gs

Sua hai gia tri:

```js
const SPREADSHEET_ID = "PASTE_YOUR_SPREADSHEET_ID_HERE";
const SHEET_NAME = "Listing Product";
```

## Cap nhat Apps Script

1. Mo Apps Script dang dung.
2. Thay toan bo noi dung cu bang `Code.gs` v1.1.3.
3. Chon `Deploy -> Manage deployments`.
4. Chon deployment hien tai va bam Edit.
5. Chon `New version`, sau do Deploy.

Sua deployment hien tai de giu nguyen Web App URL.

## Extension Chrome

Phan sua loi khoang trong nam trong `Code.gs`, nen extension Chrome v1.1.2 hien tai van co the tiep tuc su dung. Goi v1.1.3 duoc tao de dong bo source va version.
