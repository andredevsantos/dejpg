import * as clack from "@clack/prompts";
import pc from "picocolors";
import { resolve } from "node:path";
import {
  validateDirectory,
  scanFiles,
  findSameDirPairings,
  findCrossFolderPairings,
  createBackupDir,
  deleteFile,
  backupFile,
} from "./scanner";

async function processFolder(): Promise<boolean> {
  const folder = await clack.text({
    message: "Target folder path",
    placeholder: process.cwd(),
    defaultValue: process.cwd(),
    validate(value) {
      if (!value) return undefined;
    },
  });
  if (clack.isCancel(folder)) return false;

  let targetDir: string;
  try {
    targetDir = await validateDirectory(folder as string);
  } catch {
    clack.log.error(`Invalid directory: ${folder}`);
    return true;
  }

  const recursive = await clack.confirm({
    message: "Search subfolders recursively?",
    initialValue: false,
  });
  if (clack.isCancel(recursive)) return false;

  let crossFolder = false;
  if (recursive) {
    const crossFolderAnswer = await clack.confirm({
      message: "Match JPGs with RAWs across different folders? (verifies date taken via EXIF)",
      initialValue: false,
    });
    if (clack.isCancel(crossFolderAnswer)) return false;
    crossFolder = crossFolderAnswer as boolean;
  }

  // Scan
  const spin = clack.spinner();
  spin.start("Scanning for JPG and RAW files...");

  let result;
  try {
    const files = await scanFiles(targetDir, recursive as boolean);

    if (crossFolder) {
      spin.message("Reading EXIF dates for cross-folder matching...");
      result = await findCrossFolderPairings(files, {
        onProgress(read, total) {
          spin.message(`Reading EXIF dates... (${read}/${total} files)`);
        },
      });
    } else {
      result = findSameDirPairings(files);
    }
  } catch (err: any) {
    spin.stop("Scan failed.");
    clack.log.error(`Error scanning directory: ${err.message}`);
    return true;
  }
  spin.stop("Scan complete.");

  // Report
  clack.note(
    [
      `Total JPG files found:  ${pc.bold(String(result.jpgCount))}`,
      `Total RAW files found:  ${pc.bold(String(result.rawCount))}`,
      `JPGs with a RAW match:  ${pc.bold(pc.yellow(String(result.matchedJpgs.length)))}`,
      crossFolder ? pc.dim("(includes cross-folder matches verified by EXIF date)") : "",
    ]
      .filter(Boolean)
      .join("\n"),
    "Scan Results"
  );

  if (result.matchedJpgs.length === 0) {
    clack.log.info("No paired JPGs found. Nothing to do.");
    return true;
  }

  // Action choice
  const action = await clack.select({
    message: `What would you like to do with the ${result.matchedJpgs.length} paired JPG(s)?`,
    options: [
      { value: "delete", label: "Delete permanently" },
      { value: "backup", label: "Backup (move to folder)" },
      { value: "cancel", label: "Cancel" },
    ],
  });
  if (clack.isCancel(action)) return false;
  if (action === "cancel") return true;

  // Backup folder setup
  let backupDir = "";
  if (action === "backup") {
    backupDir = await createBackupDir(targetDir);
  }

  // Execute
  let processed = 0;
  let errors = 0;

  const bar = clack.progress({ max: result.matchedJpgs.length });
  bar.start(action === "delete" ? "Deleting paired JPGs" : "Backing up paired JPGs");

  for (const jpgPath of result.matchedJpgs) {
    try {
      if (action === "delete") {
        await deleteFile(jpgPath);
      } else {
        await backupFile(jpgPath, backupDir);
      }
      processed++;
    } catch (err: any) {
      errors++;
      clack.log.warn(`Failed: ${jpgPath} — ${err.message}`);
    }
    bar.advance();
  }

  bar.stop(
    action === "delete"
      ? `Deleted ${processed} JPG(s)`
      : `Backed up ${processed} JPG(s)`
  );

  // Summary
  const summary = [`${pc.green(String(processed))} file(s) processed.`];
  if (errors > 0) summary.push(`${pc.red(String(errors))} error(s).`);
  if (action === "backup") summary.push(`Backup folder: ${pc.cyan(resolve(backupDir))}`);
  clack.log.success(summary.join(" "));

  return true;
}

async function main() {
  clack.intro(pc.bgCyan(pc.black(" JPG+RAW Pairing Deleter ")));

  let keepGoing = true;
  while (keepGoing) {
    keepGoing = await processFolder();
  }

  clack.outro("Goodbye!");
}

main();
