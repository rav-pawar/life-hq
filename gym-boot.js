/* Loads the decrypted workout companion from IndexedDB and replaces this page with it.
   The HTML is written only after Life HQ unlocks gym.enc.json. This file has no personal text.
   The resulting document stays on this https origin, so the companion can keep its saved log. */
(async function () {
  const wait = document.getElementById('gym-wait');
  let html = null;
  try { html = await HQDB.getMeta('gymHtml'); } catch (e) { html = null; }
  if (typeof html !== 'string' || html.length < 100000 || html.indexOf('<html') === -1) {
    if (wait) wait.textContent = 'The workout companion is not on this device yet. Unlock Life HQ while online, then open Gym again.';
    return;
  }
  document.open();
  document.write(html);
  document.close();
})();
