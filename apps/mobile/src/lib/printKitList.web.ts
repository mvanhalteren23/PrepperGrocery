/** Development preview: show the page that a phone would print. */
export async function printHtml(html: string): Promise<void> {
  window.open(URL.createObjectURL(new Blob([html], { type: "text/html" })), "_blank");
}
