/** server/scripts 共用 CLI 参数读取。 */
export function argValue(flag, fallback, argv = process.argv) {
  const index = argv.indexOf(flag);
  return index >= 0 && argv[index + 1] ? argv[index + 1] : fallback;
}
