const photoNormalEnforcedMessages = new WeakSet();

export function markPhotoNormalEnforced(message) {
  if (message && typeof message === 'object') photoNormalEnforcedMessages.add(message);
}

export function isPhotoNormalEnforced(message) {
  return Boolean(message && typeof message === 'object' && photoNormalEnforcedMessages.has(message));
}
