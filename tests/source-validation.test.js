const fs = require('fs');
const vm = require('vm');
const assert = require('assert');

const code = fs.readFileSync(require('path').join(__dirname, '..', 'Code.gs'), 'utf8');

function makeRule(type, values) {
  return {
    type,
    values,
    getCriteriaType() { return this.type; },
    getCriteriaValues() { return this.values; },
    copy() {
      const original = this;
      return {
        nextType: original.type,
        nextValues: original.values,
        withCriteria(type, values) {
          this.nextType = type;
          this.nextValues = values;
          return this;
        },
        build() {
          return makeRule(this.nextType, this.nextValues);
        }
      };
    }
  };
}

function makeTargetRange(rule) {
  return {
    rule,
    getDataValidation() { return this.rule; },
    setDataValidation(nextRule) { this.rule = nextRule; }
  };
}

const context = {
  console,
  Set,
  SpreadsheetApp: {
    DataValidationCriteria: {
      VALUE_IN_LIST: 'VALUE_IN_LIST',
      VALUE_IN_RANGE: 'VALUE_IN_RANGE'
    }
  },
  LockService: { getScriptLock() { return {}; } },
  ContentService: {
    MimeType: { JSON: 'JSON' },
    createTextOutput() { return { setMimeType() { return this; } }; }
  },
  PropertiesService: { getScriptProperties() { return { getProperties() { return {}; } }; } },
  Logger: { log() {} }
};
vm.createContext(context);
vm.runInContext(code, context);

// Direct list: add Walmart and preserve existing options.
{
  const target = makeTargetRange(makeRule('VALUE_IN_LIST', [[
    'Kho Cali 92503', 'Amazon', 'Texas 75044', 'Instacart'
  ], true]));
  const sheet = { getRange() { return target; } };

  vm.runInContext('ensureSourceValidationAllowsValue', context)(sheet, 313, 1, 'Walmart');

  assert.deepStrictEqual(
    Array.from(target.rule.getCriteriaValues()[0]),
    ['Kho Cali 92503', 'Amazon', 'Texas 75044', 'Instacart', 'Walmart']
  );
}

// Existing Walmart: do not duplicate.
{
  const target = makeTargetRange(makeRule('VALUE_IN_LIST', [[
    'Amazon', 'Instacart', 'Walmart'
  ], true]));
  const sheet = { getRange() { return target; } };

  vm.runInContext('ensureSourceValidationAllowsValue', context)(sheet, 314, 1, 'Walmart');

  assert.deepStrictEqual(
    Array.from(target.rule.getCriteriaValues()[0]),
    ['Amazon', 'Instacart', 'Walmart']
  );
}

// Range validation: preserve range values locally and add Walmart without editing source range.
{
  const sourceRange = {
    getDisplayValues() {
      return [['Amazon'], ['Instacart'], ['Texas 75044']];
    }
  };
  const target = makeTargetRange(makeRule('VALUE_IN_RANGE', [sourceRange, true]));
  const sheet = { getRange() { return target; } };

  vm.runInContext('ensureSourceValidationAllowsValue', context)(sheet, 315, 1, 'Walmart');

  assert.strictEqual(target.rule.getCriteriaType(), 'VALUE_IN_LIST');
  assert.deepStrictEqual(
    Array.from(target.rule.getCriteriaValues()[0]),
    ['Amazon', 'Instacart', 'Texas 75044', 'Walmart']
  );
}

console.log('source validation tests passed');
