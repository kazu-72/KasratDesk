import { Download, FileSpreadsheet, Upload } from "lucide-react";
import { useState } from "react";

import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { api, type ExcelImportResult } from "@/lib/api";

import { useGym } from "./gym-context";
import { ActionButton, Field, downloadBlob } from "./ui-bits";

const localDate = new Date();
const REPORT_DATE = `${localDate.getFullYear()}-${String(localDate.getMonth() + 1).padStart(2, "0")}-${String(localDate.getDate()).padStart(2, "0")}`;
const REPORT_FILENAME = `KasratDesk_Report_${REPORT_DATE}.xlsx`;
const TEMPLATE_FILENAME = "KasratDesk_Member_Import_Template.xlsx";

export function ExportExcelButton() {
  const { busy, run } = useGym();

  return (
    <ActionButton
      size="sm"
      variant="outline"
      icon={<FileSpreadsheet />}
      loading={busy.has("excel-export")}
      onClick={() =>
        void run(
          "excel-export",
          async () => {
            const workbook = await api.exportExcel();
            downloadBlob(workbook, REPORT_FILENAME);
            return true;
          },
          {
            loading: "Preparing the Excel report…",
            success: "Report ready — choose a location in the Save As dialog",
          },
        )
      }
    >
      Export Excel
    </ActionButton>
  );
}

function ImportResultMessage({ result }: { result: ExcelImportResult }) {
  return (
    <div className="space-y-2 rounded-md border bg-muted/40 p-3 text-sm" role="status">
      <p className="font-medium">
        Imported {result.imported} · Updated {result.updated} · Skipped {result.skipped}
      </p>
      {result.errors.length > 0 ? (
        <div className="max-h-40 space-y-1 overflow-y-auto text-xs text-destructive" role="alert">
          {result.errors.map((error) => (
            <p key={`${error.row}-${error.reason}`}>
              Row {error.row}: {error.reason}
            </p>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function MemberExcelImportDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { busy, run } = useGym();
  const [file, setFile] = useState<File | null>(null);
  const [updateExisting, setUpdateExisting] = useState(false);
  const [result, setResult] = useState<ExcelImportResult | null>(null);

  const downloadTemplate = () => {
    void run(
      "excel-template",
      async () => {
        const workbook = await api.downloadMemberImportTemplate();
        downloadBlob(workbook, TEMPLATE_FILENAME);
        return true;
      },
      {
        loading: "Preparing the member import template…",
        success: "Template ready — choose a location in the Save As dialog",
      },
    );
  };

  const importFile = () => {
    if (!file) return;
    void run(
      "excel-import",
      () => api.importMembersFromExcel(file, updateExisting),
      {
        loading: "Importing members from Excel…",
        success: (value) =>
          `Import complete: ${value.imported} imported, ${value.updated} updated, ${value.skipped} skipped`,
      },
    ).then((value) => {
      if (value) setResult(value);
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Import members from Excel</DialogTitle>
          <DialogDescription>
            Upload an .xlsx workbook with Name and Phone columns. SQLite remains the source of truth.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <ActionButton
            type="button"
            size="sm"
            variant="outline"
            icon={<Download />}
            loading={busy.has("excel-template")}
            onClick={downloadTemplate}
          >
            Download Sample Template
          </ActionButton>

          <Field label="Member workbook" htmlFor="member-excel-file">
            <Input
              id="member-excel-file"
              type="file"
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              onChange={(event) => {
                setFile(event.currentTarget.files?.[0] ?? null);
                setResult(null);
              }}
            />
          </Field>

          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={updateExisting}
              onCheckedChange={(checked) => setUpdateExisting(checked === true)}
            />
            Update existing members with matching phone numbers
          </label>

          {result ? <ImportResultMessage result={result} /> : null}
        </div>

        <DialogFooter>
          <ActionButton type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Close
          </ActionButton>
          <ActionButton
            type="button"
            icon={<Upload />}
            loading={busy.has("excel-import")}
            disabled={!file}
            onClick={importFile}
          >
            Import Members
          </ActionButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
