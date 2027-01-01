/** @type {import('stylelint').Config} */
const config = {
  extends: ['stylelint-config-standard'],
  rules: {
    'selector-max-type': 0,
    'selector-pseudo-class-disallowed-list': ['has'],
    'custom-property-pattern': null,
  },
};

export default config;
