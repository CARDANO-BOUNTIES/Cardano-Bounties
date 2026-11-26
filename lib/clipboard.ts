/**
 * Robust copy-to-clipboard utility with fallback for non-secure contexts (HTTP)
 * and older browsers.
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  if (typeof window === "undefined" || !text) {
    return false;
  }

  // 1. Try modern async Clipboard API if available and in secure context
  if (navigator?.clipboard?.writeText && window.isSecureContext !== false) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy fallback on failure
    }
  }

  // 2. Legacy fallback using document.execCommand('copy')
  const previousFocus = document.activeElement as { focus?: () => void } | null;
  let textArea: HTMLTextAreaElement | null = null;
  try {
    textArea = document.createElement("textarea");
    textArea.value = text;

    // Prevent scrolling and maintain viewport position
    textArea.style.position = "fixed";
    textArea.style.top = "0";
    textArea.style.left = "0";
    textArea.style.width = "2em";
    textArea.style.height = "2em";
    textArea.style.padding = "0";
    textArea.style.border = "none";
    textArea.style.outline = "none";
    textArea.style.boxShadow = "none";
    textArea.style.background = "transparent";
    textArea.style.opacity = "0";
    textArea.setAttribute("aria-hidden", "true");

    document.body.appendChild(textArea);
    textArea.focus();
    textArea.select();

    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    if (textArea) {
      try {
        document.body.removeChild(textArea);
      } catch {
        // Ignore if already detached
      }
    }
    if (previousFocus && typeof previousFocus.focus === "function") {
      previousFocus.focus();
    }
  }
}
