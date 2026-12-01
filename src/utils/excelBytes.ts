import type { Workbook } from 'exceljs';

/**
 * The bytes of an Excel file, with every sheet's row layout fixed first.
 *
 * exceljs gives each sheet a default text descent of 55 (`<sheetFormatPr x14ac:dyDescent="55">`);
 * Excel's own files use 0.25. With 55, Excel lays rows out wrongly: header rows (frozen panes, tall
 * wrapped headers) showed blank until a column width was changed and Excel redrew the sheet.
 * Every export writes its workbook through here.
 */
export async function excelBytes(workbook: Workbook): Promise<Uint8Array<ArrayBuffer>> {
  workbook.eachSheet((sheet) => {
    sheet.properties.dyDescent = 0.25;
  });
  const buffer = await workbook.xlsx.writeBuffer();
  // A typed array (Node's Buffer) is copied element by element, so its offset into a larger buffer is kept right.
  return new Uint8Array(buffer as unknown as ArrayLike<number>);
}
