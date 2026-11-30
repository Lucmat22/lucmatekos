function createServiceNumber(sequence) {
  return `LM-${String(sequence).padStart(4, "0")}`;
}

module.exports = { createServiceNumber };
