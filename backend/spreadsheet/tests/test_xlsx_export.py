"""XLSX export embeds a native chart for sparkline cells (MED-295)."""
import io
from decimal import Decimal

from django.test import TestCase
from openpyxl import load_workbook
from openpyxl.chart import LineChart
from rest_framework.test import APIClient

from spreadsheet.models import (
    Cell, CellValueType, ComputedCellType, SheetColumn, SheetRow,
    SpreadsheetCellFormat, SpreadsheetHighlight,
)
from spreadsheet.xlsx_export import build_sheet_workbook
from spreadsheet.tests.test_services import (
    create_test_organization, create_test_project, create_test_sheet,
    create_test_spreadsheet, create_test_user,
)


class TestXlsxExport(TestCase):
    def setUp(self):
        self.user = create_test_user()
        self.org = create_test_organization()
        self.project = create_test_project(self.org, owner=self.user)
        self.spreadsheet = create_test_spreadsheet(self.project)
        self.sheet = create_test_sheet(self.spreadsheet)
        self.rows = {i: SheetRow.objects.create(sheet=self.sheet, position=i) for i in range(5)}
        self.cols = {
            i: SheetColumn.objects.create(sheet=self.sheet, position=i, name=chr(ord('A') + i))
            for i in range(5)
        }
        for r, v in enumerate([10, 20, 15, 30, 25]):
            Cell.objects.create(
                sheet=self.sheet, row=self.rows[r], column=self.cols[0],
                value_type=CellValueType.NUMBER, number_value=Decimal(v),
                computed_type=ComputedCellType.NUMBER, computed_number=Decimal(v),
            )
        # sparkline in E1 charting A1:A5
        Cell.objects.create(
            sheet=self.sheet, row=self.rows[0], column=self.cols[4],
            value_type=CellValueType.FORMULA,
            raw_input='=SPARKLINE(A1:A5)', formula_value='=SPARKLINE(A1:A5)',
        )

    def _load(self):
        return load_workbook(io.BytesIO(build_sheet_workbook(self.sheet)))

    def test_values_are_written(self):
        ws = self._load().active
        assert ws['A1'].value == 10
        assert ws['A5'].value == 25

    def test_sparkline_becomes_a_native_line_chart(self):
        ws = self._load().active
        assert len(ws._charts) == 1
        assert isinstance(ws._charts[0], LineChart)

    def test_sparkline_cell_has_no_json_payload(self):
        ws = self._load().active
        assert ws['E1'].value is None  # the JSON payload is never written as a value

    def test_chart_is_linked_to_the_source_range(self):
        # The native chart must reference the real cells (A1:A5), not embed a snapshot.
        ws = self._load().active
        series = ws._charts[0].series
        assert len(series) == 1
        ref = series[0].val.numRef.f  # e.g. "Sheet1!$A$1:$A$5"
        assert '$A$1:$A$5' in ref

    def test_chart_series_carries_spec_color(self):
        # A colored spec paints the native series line (openpyxl stores RRGGBB, no '#').
        Cell.objects.create(
            sheet=self.sheet, row=self.rows[1], column=self.cols[4],
            value_type=CellValueType.FORMULA,
            raw_input='=SPARKLINE(A1:A5, "line", "#3CCED7")',
            formula_value='=SPARKLINE(A1:A5, "line", "#3CCED7")',
        )
        ws = self._load().active
        fills = [
            c.series[0].graphicalProperties.line.solidFill
            for c in ws._charts
            if c.series and c.series[0].graphicalProperties.line.solidFill is not None
        ]
        assert any('3CCED7' in str(f) for f in fills)

    def test_export_survives_illegal_sheet_title(self):
        # A sheet named with Excel-illegal chars must not crash the export.
        self.sheet.name = 'Q1/Q2:[2026]*?'
        self.sheet.save()
        wb = self._load()  # would raise before the title is sanitized
        title = wb.active.title
        assert not any(ch in title for ch in '\\/?*[]:')
        assert len(title) <= 31

    def test_export_endpoint_sanitizes_content_disposition(self):
        # A quote/newline in the sheet name must not break or inject the header.
        self.sheet.name = 'evil"\r\nname'
        self.sheet.save()
        client = APIClient()
        client.force_authenticate(user=self.user)
        url = (
            f'/api/spreadsheet/spreadsheets/{self.spreadsheet.slug}/'
            f'sheets/{self.sheet.id}/export.xlsx'
        )
        response = client.get(url)
        assert response.status_code == 200
        disposition = response['Content-Disposition']
        assert '"' not in disposition.replace('filename="', '').rstrip('"')
        assert '\r' not in disposition and '\n' not in disposition

    def test_export_endpoint_returns_xlsx_with_chart(self):
        client = APIClient()
        client.force_authenticate(user=self.user)
        url = (
            f'/api/spreadsheet/spreadsheets/{self.spreadsheet.slug}/'
            f'sheets/{self.sheet.id}/export.xlsx'
        )
        response = client.get(url)
        assert response.status_code == 200
        assert 'spreadsheetml.sheet' in response['Content-Type']
        assert 'attachment' in response['Content-Disposition']
        ws = load_workbook(io.BytesIO(response.content)).active
        assert len(ws._charts) == 1
        assert isinstance(ws._charts[0], LineChart)

    def test_cell_font_formatting_is_written(self):
        SpreadsheetCellFormat.objects.create(
            sheet=self.sheet, row_index=0, column_index=0,
            bold=True, italic=True, strikethrough=True,
            text_color='#DC2626', font_family='Arial, sans-serif', font_size=14,
        )
        cell = self._load().active['A1']
        assert cell.font.bold is True
        assert cell.font.italic is True
        assert cell.font.strike is True
        assert cell.font.name == 'Arial'
        assert cell.font.size == 14
        assert cell.font.color.rgb == 'FFDC2626'

    def test_highlight_fill_and_precedence(self):
        # created most specific first, so the fill order must come from the scope
        SpreadsheetHighlight.objects.create(
            spreadsheet=self.spreadsheet, sheet=self.sheet,
            scope='CELL', row_index=0, col_index=1, color='#FBCFE8',
        )
        SpreadsheetHighlight.objects.create(
            spreadsheet=self.spreadsheet, sheet=self.sheet,
            scope='ROW', row_index=0, color='#BFDBFE',
        )
        SpreadsheetHighlight.objects.create(
            spreadsheet=self.spreadsheet, sheet=self.sheet,
            scope='COLUMN', col_index=0, color='#FEF08A',
        )
        ws = self._load().active
        assert ws['B1'].fill.fgColor.rgb == 'FFFBCFE8'  # cell beats row
        assert ws['A1'].fill.fgColor.rgb == 'FFBFDBFE'  # row beats column
        assert ws['A2'].fill.fgColor.rgb == 'FFFEF08A'  # column only

    def test_number_formats_are_written(self):
        SpreadsheetCellFormat.objects.create(
            sheet=self.sheet, row_index=0, column_index=0,
            number_format={'type': 'PERCENT', 'decimal_places': 2},
        )
        SpreadsheetCellFormat.objects.create(
            sheet=self.sheet, row_index=1, column_index=0,
            number_format={'type': 'CURRENCY', 'currency_code': 'GBP', 'decimal_places': 2},
        )
        ws = self._load().active
        assert ws['A1'].number_format == '0.00%'
        assert ws['A2'].number_format == '[$£-809]#,##0.00'

    def test_default_column_width_and_row_height(self):
        label = 'A long label on an ordinary worksheet stays on one line'
        Cell.objects.create(
            sheet=self.sheet, row=self.rows[0], column=self.cols[1], raw_input=label,
            string_value=label, value_type=CellValueType.STRING,
        )
        ws = self._load().active
        assert ws.column_dimensions['A'].width == 16
        assert ws.row_dimensions[1].height == 18
        assert ws['B1'].value == label and not ws['B1'].alignment.wrap_text
        assert ws.column_dimensions['B'].width == 16


class TestPivotXlsxExport(TestCase):
    client_class = APIClient
    metric = 'Net Revenue Attributed To Returning Customers'
    campaign = 'Enterprise Customer Acquisition Campaign Australia'
    fields = ['Region', 'Campaign', metric]
    grouped_rows = [fields, ['East', campaign, '100'], ['East', campaign, '150']]

    @classmethod
    def setUpTestData(cls):
        cls.user = create_test_user()
        project = create_test_project(create_test_organization(), owner=cls.user)
        book = create_test_spreadsheet(project)
        cls.source = create_test_sheet(book, 'Source')
        cls.pivot = create_test_sheet(book, 'Pivot', position=1)
        cls.sheets_url = f'/api/spreadsheet/spreadsheets/{book.slug}/sheets/'

    def _export(self, rows, value_config, column_fields=('Campaign',)):
        self.client.force_authenticate(user=self.user)
        operations = [
            {'operation': 'set', 'row': r, 'column': c, 'raw_input': value}
            for r, row in enumerate(rows) for c, value in enumerate(row)
        ]
        if operations:
            batch = self.client.post(
                f'{self.sheets_url}{self.source.pk}/cells/batch/',
                {'operations': operations, 'auto_expand': True}, format='json',
            )
            assert batch.status_code == 200
        path = f'{self.sheets_url}{self.pivot.pk}/'
        config = self.client.post(path + 'pivot-config/', {
            'source_sheet_id': self.source.pk, 'rows_config': ['Region'],
            'columns_config': list(column_fields), 'values_config': [value_config],
        }, format='json')
        assert config.status_code == 200
        recompute = self.client.post(path + 'pivot-recompute/', {}, format='json')
        assert recompute.status_code == 202
        assert recompute.data['status'] == 'ok', recompute.data
        download = self.client.get(path + 'export.xlsx')
        assert download.status_code == 200 and 'attachment' in download['Content-Disposition']
        return load_workbook(io.BytesIO(download.content)).active

    def test_group_and_average_headers_keep_full_values_and_automatic_row_heights(self):
        SpreadsheetCellFormat.objects.create(sheet=self.pivot, row_index=0, column_index=1, bold=True)
        ws = self._export(self.grouped_rows, {'field': self.metric, 'aggregation': 'AVG'})
        assert (ws['B1'].value, ws['B2'].value) == (self.campaign, f'AVG({self.metric})')
        assert ws.column_dimensions['B'].width == 32
        assert ws['B1'].alignment.wrap_text and ws['B2'].alignment.wrap_text
        assert ws.row_dimensions[1].height is None and ws.row_dimensions[2].height is None
        assert ws['B1'].font.bold and not ws['A1'].alignment.wrap_text
        assert (ws['A3'].value, ws['B3'].value) == ('East', 125)
        assert ws.row_dimensions[3].height == 18

    def test_hyphenated_campaign_uses_a_two_line_width_in_the_download(self):
        campaign = self.campaign.replace(' ', '-')
        regional_campaign = 'West_-(InternationalCustomerAcquisition)'
        rows = [self.fields, ['East', campaign, '125'], ['East', regional_campaign, '75']]
        ws = self._export(rows, {'field': self.metric, 'aggregation': 'SUM'})
        assert (ws['B1'].value, ws['B2'].value) == (campaign, f'SUM({self.metric})')
        assert ws.column_dimensions['B'].width == 32
        assert ws['B1'].alignment.wrap_text and ws['B2'].alignment.wrap_text
        assert ws.row_dimensions[1].height is None and ws.row_dimensions[2].height is None
        assert (ws['A3'].value, ws['B3'].value) == ('East', 125)
        assert ws['C1'].value == regional_campaign and ws['C1'].alignment.wrap_text
        assert ws.column_dimensions['C'].width == 36
        assert ws['C3'].value == 75

    def test_omitted_aggregation_wraps_the_default_sum_in_the_second_header_row(self):
        ws = self._export(self.grouped_rows, {'field': self.metric})
        assert (ws['B1'].value, ws['B2'].value) == (self.campaign, f'SUM({self.metric})')
        assert ws['B2'].alignment.wrap_text and ws.row_dimensions[2].height is None
        assert ws['B3'].value == 250

    def test_only_materialized_header_is_auto_sized_for_ungrouped_results(self):
        region = 'Eastern Australia and New Zealand Sales Territory'
        rows = [self.fields, [region, '', '125']]
        for columns in (['Campaign'], []):
            with self.subTest(columns=columns):
                ws = self._export(rows, {'field': self.metric, 'aggregation': 'SUM'}, columns)
                assert ws['B1'].value == f'SUM({self.metric})' and ws['B1'].alignment.wrap_text
                assert ws.row_dimensions[1].height is None
                assert ws['A2'].value == region and not ws['A2'].alignment.wrap_text
                assert ws.column_dimensions['A'].width == 16
                assert ws['B2'].value == 125 and not ws['B2'].alignment.wrap_text
                assert ws.row_dimensions[2].height == 18

    def test_capped_column_keeps_both_long_labels_eligible_for_excel_auto_fit(self):
        label = 'Quarterly targets for ' * 9 + 'Australia'
        wide_metric = 'W' * 45
        SpreadsheetCellFormat.objects.create(
            sheet=self.pivot, row_index=1, column_index=1, font_family='Arial, sans-serif', font_size=11,
        )
        rows = [['Region', 'Campaign', wide_metric], ['East', label, '125']]
        ws = self._export(rows, {'field': wide_metric, 'aggregation': 'SUM'})
        assert ws['B1'].value == label and ws['B1'].alignment.wrap_text
        assert ws.column_dimensions['B'].width == 64
        assert ws.row_dimensions[1].height is None
        assert ws['B2'].value == f'SUM({wide_metric})' and ws['B2'].alignment.wrap_text
        assert (ws['B2'].font.name, ws['B2'].font.size) == ('Arial', 11)
        assert ws.row_dimensions[2].height is None

    def test_empty_source_only_materializes_a_header_when_fields_exist(self):
        value_config = {'field': self.metric, 'aggregation': 'SUM'}
        ws = self._export([], value_config)
        assert ws['A1'].value is None
        assert not ws.row_dimensions and not ws.column_dimensions

        ws = self._export([self.fields], value_config)
        assert ws.max_row == 1
        assert ws['A1'].value == 'Region' and ws['B1'].value == f'SUM({self.metric})'
        assert ws['B1'].alignment.wrap_text and ws.row_dimensions[1].height is None
        assert ws['A2'].value is None and ws['B2'].value is None
        assert 2 not in ws.row_dimensions
