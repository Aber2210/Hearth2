// Form controls over CDP for the browser smoke scenarios: selects and buttons found by their aria-label, file
// inputs, and waiting for a downloaded text file. Shared by more than one scenario (WU-280).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { waitFor } from './smoke-helpers.mjs';

export const setSelect = (page, label, value) => page.evaluate(`(() => {
  const select = Array.from(document.querySelectorAll('select')).find((node) => node.getAttribute('aria-label') === ${JSON.stringify(label)});
  if (!select) return false;
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
  setter.call(select, ${JSON.stringify(value)});
  select.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`);

export const selectValue = (page, label) => page.evaluate(`(() => {
  const select = Array.from(document.querySelectorAll('select')).find((node) => node.getAttribute('aria-label') === ${JSON.stringify(label)});
  return select ? select.value : null;
})()`);

export const selectAt = (page, label, index, value) => page.evaluate(`(() => {
  const selects = Array.from(document.querySelectorAll('select')).filter((node) => node.getAttribute('aria-label') === ${JSON.stringify(label)});
  const select = selects[${index}];
  if (!select) return false;
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
  setter.call(select, ${JSON.stringify(value)});
  select.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`);

export const selectValueAt = (page, label, index) => page.evaluate(`(() => {
  const selects = Array.from(document.querySelectorAll('select')).filter((node) => node.getAttribute('aria-label') === ${JSON.stringify(label)});
  const select = selects[${index}];
  return select ? select.value : null;
})()`);

export const selectCount = (page, label) => page.evaluate(`Array.from(document.querySelectorAll('select')).filter((node) => node.getAttribute('aria-label') === ${JSON.stringify(label)}).length`);

export const clickAriaButton = (page, label) => page.evaluate(`(() => {
  const button = Array.from(document.querySelectorAll('button')).find((node) => node.getAttribute('aria-label') === ${JSON.stringify(label)});
  if (!button || button.disabled) return false;
  button.click();
  return true;
})()`);

export const waitDownloadText = (dir, fileName, check, label) => waitFor(() => {
  const path = join(dir, fileName);
  if (!existsSync(path)) return '';
  const text = readFileSync(path, 'utf8');
  return check(text) ? text : '';
}, label, 20000);

export const setFileInput = async (page, files) => {
  await page.send('DOM.enable');
  const document = await page.send('DOM.getDocument', { depth: 0 });
  const node = await page.send('DOM.querySelector', { nodeId: document.root.nodeId, selector: 'input[type="file"]' });
  if (!node?.nodeId) return false;
  await page.send('DOM.setFileInputFiles', { nodeId: node.nodeId, files });
  return true;
};
