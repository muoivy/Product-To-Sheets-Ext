const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const path = require('path');

const code = fs.readFileSync(path.join(__dirname, '..', 'background.js'), 'utf8');
const context = {
  console,
  setTimeout,
  clearTimeout,
  AbortController,
  chrome: {
    runtime: {
      onMessage: { addListener() {} },
      getURL(value) { return value; }
    }
  }
};
vm.createContext(context);
vm.runInContext(code, context);

const html = `<!DOCTYPE html><html><body><div><img></div><div style="text-align:center;font-family:monospace">The data you entered in cell A313 violates the data validation rules set on this cell. Please enter one of the following values: Amazon, Instacart.</div></body></html>`;
const message = vm.runInContext('extractAppsScriptHtmlError', context)(html);
assert.strictEqual(
  message,
  'The data you entered in cell A313 violates the data validation rules set on this cell. Please enter one of the following values: Amazon, Instacart.'
);
console.log('background HTML error parsing test passed');
