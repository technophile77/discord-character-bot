# Bundled source texts

These are the public-domain texts behind the preset characters. `/character preset` reads them from this folder, so nothing is downloaded.

| File | Work | Author, year | Project Gutenberg ebook |
|---|---|---|---|
| `dracula.txt` | Dracula | Bram Stoker, 1897 | #345 |
| `carmilla.txt` | Carmilla | J. Sheridan Le Fanu, 1872 | #10007 |
| `holmes-study-in-scarlet.txt` | A Study in Scarlet | Arthur Conan Doyle, 1887 | #244 |
| `holmes-sign-of-the-four.txt` | The Sign of the Four | Arthur Conan Doyle, 1890 | #2097 |
| `holmes-adventures.txt` | The Adventures of Sherlock Holmes | Arthur Conan Doyle, 1892 | #1661 |
| `poe-works-1.txt` to `poe-works-5.txt` | The Works of Edgar Allan Poe, Raven Edition, Volumes 1 to 5 | Edgar Allan Poe (1809–1849); edition of 1903 | #2147 to #2151 |

## How they were made

`node scripts/fetch-sources.mjs` downloads each ebook and keeps only the text between the `*** START OF ...` and `*** END OF ...` lines. That removes the Project Gutenberg header, footer and license. The script also makes two cuts:

- **Poe, Volume 1** starts at his first tale, "The Unparalleled Adventures of One Hans Pfaal". The editors' essays before it, on Poe's life and death, are left out, because Poe plays himself in September 1849 and must not read about his own death.
- **Dracula** ends at "THE END". The 1916 reprint follows it with a publisher's list of other books.

## Copyright

The works are in the public domain in the United States, where every one of them was published before 1930. The Project Gutenberg License lets anyone redistribute a public-domain ebook once every reference to Project Gutenberg is removed, along with the license and the trademark. The script checks that the word "Gutenberg" is gone from every file, and so does the test suite.

Copyright terms differ between countries. Outside the United States, check the law where you live before you copy or share these files. All of these authors died more than 70 years ago (Le Fanu in 1873, Poe in 1849, Stoker in 1912, Conan Doyle in 1930), so the works are public domain in most countries with a term of life plus 70 years.
