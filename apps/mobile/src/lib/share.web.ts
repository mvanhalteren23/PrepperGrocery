/** Development preview: download what a phone would share. */
function download(name: string, text: string, type: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
}

export async function shareText(message: string): Promise<void> {
  download("shared.txt", message, "text/plain");
}

export async function shareCsv(name: string, text: string): Promise<void> {
  download(name, text, "text/csv");
}
