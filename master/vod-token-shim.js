'use strict';

module.exports = {
  async generateSelfToken() {
    throw new Error('VOD self-token not enabled on headless Master; client uses sigkey fallback');
  },
  getTokenStatus() {
    return { ready: false, mode: 'headless-master' };
  }
};
