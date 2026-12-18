export default async () => defineMany(
  'custom',
  async n => 'row-' + n,
  async n => ({ n }),
  [1, 2],
);
