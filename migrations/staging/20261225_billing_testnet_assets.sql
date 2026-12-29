-- TYLKO STAGING. Testowe USDC Circle; prawdziwe sieci na stagingu wyłączone. Testowego USDT dostawca nie wydaje.
UPDATE billing.assets SET enabled = false;
INSERT INTO billing.assets (id, network, chain_id, symbol, contract, decimals, issuer, enabled) VALUES
  ('usdc-polygon-amoy',     'polygon-amoy',     80002,  'USDC', '0x41e94eb019c0762f9bfcf9fb1e58725bfb0e7582', 6, 'Circle (test)', true),
  ('usdc-arbitrum-sepolia', 'arbitrum-sepolia', 421614, 'USDC', '0x75faf114eafb1bdbe2f0316df893fd58ce46aa4d', 6, 'Circle (test)', true),
  ('usdc-base-sepolia',     'base-sepolia',     84532,  'USDC', '0x036cbd53842c5426634e7929541ec2318f3dcf7e', 6, 'Circle (test)', true)
ON CONFLICT (id) DO UPDATE SET enabled = true;
