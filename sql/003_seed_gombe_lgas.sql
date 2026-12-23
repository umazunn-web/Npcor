-- Gombe State's 11 Local Government Areas. Please verify against the official NPC/INEC list before real use.
-- Wards and enumeration areas are NOT seeded: import them from approved data (Geography > Import).
INSERT INTO lga (state_id, name)
SELECT s.id, n.name FROM state s CROSS JOIN (VALUES ('Akko'),('Balanga'),('Billiri'),('Dukku'),('Funakaye'),('Gombe'),('Kaltungo'),('Kwami'),('Nafada'),('Shongom'),('Yamaltu/Deba')) AS n(name)
WHERE s.slug = 'gombe' ON CONFLICT DO NOTHING;
