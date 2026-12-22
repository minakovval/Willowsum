/**
 * A SYNTHETIC export of a person's own table (invented people, banks, shops and amounts; no value of any real file):
 * 21 columns, comma-delimited, UTF-8 with a BOM. The date is in three columns (day, month, year) and, besides, in one
 * column that holds dd.mm.yyyy, only a time or «N/A»; «—» and «N/A» are empty values; the currency of the operation is
 * EUR, UAH, USD, AED or «—»; the source names the account. 25 rows with a full date, 7 with only a time, 5 with «N/A»,
 * 2 with no amount of the operation («—»; only the amount converted to EUR).
 */
export const USER_TABLE_DMY_LINES: readonly string[] = [
  "Transaction ID,Day,Month,Year,Дата i час операції,Type of transaction,Деталі операції,Type,Category,Category Details,SUM in EUR,Source,MCC,Сума в валюті картки,Курс,Operation amount,Сума комісій (UAH),Сума кешбеку (UAH),Залишок після операції,Валюта операції,Валюта картки",
  "TX-0001,3,1,2026,03.01.2026,Card payment,Demo Market,Expence,Food,Groceries,-11.20,Ira Testbank,5411,-480.00,42.80,-480.00,—,—,520.00,UAH,UAH",
  "TX-0002,4,1,2026,04.01.2026,Card payment,Demo Cafe,Expence,Food,Cafes,-3.50,Ira Testbank,5812,-150.00,42.80,-150.00,—,—,370.00,UAH,UAH",
  "TX-0003,5,1,2026,05.01.2026,Card payment,Demo Taxi,Expence,Transport,Taxi,-4.10,Ira Testbank Black,4121,-175.50,42.80,-175.50,—,—,824.50,UAH,",
  "TX-0004,7,1,2026,07.01.2026,Card payment,Salary Demo Ltd,Income,Salary,—,2400.00,Ira Testbank EUR,—,—,—,2400.00,—,—,—,EUR,",
  "TX-0005,8,1,2026,08.01.2026,Card payment,Demo Pharmacy,Expence,Health,Pharmacy,-6.00,Ira Testbank,5912,-260.00,42.80,-260.00,—,—,110.00,UAH,UAH",
  "TX-0006,9,1,2026,09.01.2026,Card payment,Demo Market,Expence,Food,Groceries,-27.90,Ira Testbank EUR,5411,—,—,-27.90,—,—,—,EUR,",
  "TX-0007,10,1,2026,10.01.2026,Card payment,Online store,Expence,Shopping,Gadgets,-18.00,Ira Testbank Black,5732,-20.00,1.11,-20.00,—,—,804.50,USD,",
  "TX-0008,12,1,2026,12.01.2026,Card payment,Demo Hotel Dubai,Expence,Travel,Hotels,-85.00,Ira Testbank EUR,7011,—,—,-340.00,—,—,—,AED,",
  "TX-0009,14,1,2026,14.01.2026,Card payment,Demo Market,Expence,Food,Groceries,-9.40,Ira Testbank,5411,-400.00,42.80,-400.00,—,—,-290.00,UAH,UAH",
  "TX-0010,15,1,2026,15.01.2026,Card payment,To cash,Transfer,Transfers,—,-100.00,Ira Testbank EUR,—,—,—,-100.00,—,—,—,EUR,",
  "TX-0011,15,1,2026,15.01.2026,Card payment,From card,Transfer,Transfers,—,100.00,Cash,—,—,—,100.00,—,—,—,EUR,",
  "TX-0012,18,1,2026,18.01.2026,Card payment,Demo Cinema,Expence,Leisure,Services,-7.20,Ira Testbank,7832,-310.00,42.80,-310.00,—,—,-600.00,UAH,UAH",
  "TX-0013,22,1,2026,22.01.2026,Card payment,Demo Bakery,Expence,Food,Groceries,-2.30,Ira Testbank Black,5462,-100.00,42.80,-100.00,—,—,704.50,UAH,",
  "TX-0014,25,1,2026,25.01.2026,Card payment,Refund Demo Store,Income,Refund,—,14.00,Ira Testbank,5732,600.00,42.80,600.00,—,—,0.00,UAH,UAH",
  "TX-0015,27,1,2026,27.01.2026,Card payment,Demo Gas,Expence,Transport,Taxi,-30.00,Ira Testbank,5541,-1300.00,42.80,-1300.00,—,—,-1300.00,UAH,UAH",
  "TX-0016,2,2,2026,02.02.2026,Card payment,Demo Market,Expence,Food,Groceries,-13.10,Ira Testbank,5411,-560.00,42.80,-560.00,—,—,-1860.00,UAH,UAH",
  "TX-0017,3,2,2026,03.02.2026,Card payment,Demo Gym,Expence,Health,Pharmacy,-25.00,Ira Testbank EUR,7997,—,—,-25.00,—,—,—,EUR,",
  "TX-0018,5,2,2026,05.02.2026,Card payment,Interest Demo Bank,Income,Interest,—,1.20,Ira Testbank EUR,—,—,—,1.20,—,—,—,EUR,",
  "TX-0019,8,2,2026,08.02.2026,Card payment,Demo Cafe,Expence,Food,Cafes,-4.80,Ira Testbank Black,5812,-205.00,42.80,-205.00,—,—,499.50,UAH,",
  "TX-0020,9,2,2026,09.02.2026,Card payment,Demo Taxi,Expence,Transport,Taxi,-5.20,Ira Testbank,4121,-222.00,42.80,-222.00,—,—,-2082.00,UAH,UAH",
  "TX-0021,11,2,2026,11.02.2026,Card payment,Demo Books,Expence,Shopping,Gadgets,-16.00,Ira Testbank,5942,-680.00,42.80,-680.00,—,—,-2762.00,UAH,UAH",
  "TX-0022,14,2,2026,14.02.2026,Card payment,Demo Flowers,Expence,Gifts,Gadgets,-22.00,Ira Testbank Black,5992,-940.00,42.80,-940.00,—,—,-440.50,UAH,",
  "TX-0023,16,2,2026,16.02.2026,Card payment,Demo Market,Expence,Food,Groceries,-8.80,Cash,5411,—,—,-8.80,—,—,—,EUR,",
  "TX-0024,19,2,2026,19.02.2026,Card payment,Salary Demo Ltd,Income,Salary,—,2400.00,Ira Testbank EUR,—,—,—,2400.00,—,—,—,EUR,",
  "TX-0025,24,2,2026,24.02.2026,Card payment,Demo Hotel Abu Dhabi,Expence,Travel,Hotels,-110.00,Ira Testbank EUR,7011,—,—,-440.00,—,—,—,AED,",
  "TX-0026,28,2,2026,28.02.2026,Card payment,Demo Market,Expence,Food,Groceries,-10.30,Ira Testbank,5411,-440.00,42.80,-440.00,—,—,-3202.00,UAH,UAH",
  "TX-0027,6,1,2026,11:09:51,-,Demo Kiosk,Expence,Food,Groceries,-1.50,Cash,5499,—,—,-1.50,—,—,—,EUR,",
  "TX-0028,13,1,2026,12:16:04,-,Demo Kiosk,Expence,Food,Groceries,-2.10,Cash,5499,—,—,-2.10,—,—,—,EUR,",
  "TX-0029,20,1,2026,13:23:17,-,Demo Parking,Expence,Transport,Taxi,-3.00,Ira Testbank Black,7523,-130.00,42.80,-130.00,—,—,-570.50,UAH,",
  "TX-0030,4,2,2026,14:30:30,-,Demo Kiosk,Expence,Food,Groceries,-1.90,Cash,5499,—,—,-1.90,—,—,—,EUR,",
  "TX-0031,12,2,2026,15:37:43,-,Demo Market,Expence,Food,Groceries,-6.40,Ira Testbank,5411,-275.00,42.80,-275.00,—,—,-3477.00,UAH,UAH",
  "TX-0032,22,2,2026,16:44:56,-,Demo Market,Expence,Food,Groceries,-7.30,Ira Testbank,5411,-312.00,42.80,-312.00,—,—,-3789.00,UAH,UAH",
  "TX-0033,26,2,2026,17:51:09,-,Demo Kiosk,Expence,Food,Groceries,-2.50,Cash,5499,—,—,-2.50,—,—,—,EUR,",
  "TX-0034,11,1,2026,N/A,Card payment,Demo Laundry,Expence,Home,Services,-5.00,Ira Testbank Black,7211,N/A,N/A,-215.00,N/A,N/A,—,UAH,",
  "TX-0035,17,1,2026,N/A,Card payment,Demo Market,Expence,Food,Groceries,-9.90,Ira Testbank,5411,N/A,N/A,-425.00,N/A,N/A,—,UAH,UAH",
  "TX-0036,1,2,2026,N/A,Card payment,Demo Barber,Expence,Personal,Services,-12.00,Ira Testbank EUR,7230,N/A,N/A,-12.00,N/A,N/A,—,EUR,",
  "TX-0037,18,2,2026,N/A,Card payment,Demo Taxi,Expence,Transport,Taxi,-4.40,Ira Testbank,4121,N/A,N/A,-190.00,N/A,N/A,—,UAH,UAH",
  "TX-0038,27,2,2026,N/A,Card payment,Demo Kiosk,Expence,Food,Groceries,-1.20,Cash,5499,N/A,N/A,-1.20,N/A,N/A,—,EUR,",
  "TX-0039,21,1,2026,21.01.2026,Card payment,Bank adjustment,Expence,Fees,—,-0.50,Ira Testbank EUR,—,—,—,—,—,—,—,—,",
  "TX-0040,23,2,2026,23.02.2026,Card payment,Bank adjustment,Expence,Fees,—,-0.40,Ira Testbank,—,—,—,—,—,—,—,—,UAH",
];

export const USER_TABLE_DMY_ROWS = USER_TABLE_DMY_LINES.length - 1;
/** The rows read: a card amount, or an operation in the currency known for the account. */
export const USER_TABLE_DMY_VALID = 21;

export const userTableDmyBytes = (): Uint8Array =>
  new TextEncoder().encode("\uFEFF" + USER_TABLE_DMY_LINES.join("\r\n") + "\r\n");
