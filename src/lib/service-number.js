/**
 * Generate a unique, human-readable service number.
 * Format: LM-0000, LM-0001, LM-0002...
 */
function createServiceNumber(sequence) {
  return `LM-${String(sequence).padStart(4, "0")}`;
}

module.exports = { createServiceNumber };
