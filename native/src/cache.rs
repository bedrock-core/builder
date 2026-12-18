use napi::{
    Env, Task,
    bindgen_prelude::{AsyncTask, Buffer, Error, Result},
};
use napi_derive::napi;
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

pub const DIRECTORY: &str = ".bedrock-core/cache/build";

#[napi]
pub struct BuildCache {
    directory: PathBuf,
}

#[napi]
impl BuildCache {
    #[napi(constructor)]
    pub fn new(root: String) -> Result<Self> {
        let mut directory = dunce::canonicalize(root).map_err(cache_error)?;
        for component in Path::new(DIRECTORY).iter() {
            directory.push(component);
            match fs::create_dir(&directory) {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(cache_error(error)),
            }
            if dunce::canonicalize(&directory).map_err(cache_error)? != directory
                || !directory.is_dir()
            {
                return Err(Error::from_reason(
                    "Builder cache directory is redirected or inaccessible",
                ));
            }
        }
        Ok(Self { directory })
    }

    #[napi]
    pub fn load(&self, key: String) -> Result<Option<Buffer>> {
        let file = self.file(&key)?;
        if !fs::symlink_metadata(&file).is_ok_and(|entry| entry.is_file()) {
            return Ok(None);
        }
        Ok(fs::read(file).ok().map(Buffer::from))
    }

    #[napi]
    pub fn store(&self, key: String, data: Buffer) -> Result<()> {
        let file = self.file(&key)?;
        let mut temp = tempfile::NamedTempFile::new_in(&self.directory).map_err(cache_error)?;
        temp.write_all(&data).map_err(cache_error)?;
        temp.persist(file).map_err(cache_error)?;
        Ok(())
    }

    fn file(&self, key: &str) -> Result<PathBuf> {
        if key.len() != 64 || !key.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err(Error::from_reason("Invalid Builder cache key"));
        }
        Ok(self.directory.join(format!("{key}.entry")))
    }
}

fn cache_error(error: impl std::fmt::Display) -> Error {
    Error::from_reason(format!("Builder cache: {error}"))
}

fn start_digest(actual: &Path, kind: u8) -> Sha256 {
    let mut digest = Sha256::new();
    digest.update(actual.as_os_str().as_encoded_bytes());
    digest.update([0, kind]);
    digest
}

// Discovery can fingerprint the bytes it parsed without reading the file again.
pub(crate) fn source_digest(path: &Path, source: &[u8]) -> io::Result<String> {
    let mut digest = start_digest(&dunce::canonicalize(path)?, b'f');
    digest.update(source);
    Ok(format!("{:x}", digest.finalize()))
}

fn fingerprint(path: &Path, content: bool) -> io::Result<String> {
    let actual = match dunce::canonicalize(path) {
        Ok(actual) => actual,
        Err(e)
            if matches!(
                e.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
            ) =>
        {
            return Ok("missing".into());
        }
        Err(e) => return Err(e),
    };
    let meta = fs::metadata(&actual)?;
    let mut digest = start_digest(
        &actual,
        if meta.is_file() {
            b'f'
        } else if meta.is_dir() {
            b'd'
        } else {
            b'?'
        },
    );
    if content && meta.is_file() {
        io::copy(&mut fs::File::open(&actual)?, &mut digest)?;
    } else if content && meta.is_dir() {
        let mut entries = Vec::new();
        for entry in fs::read_dir(&actual)? {
            let entry = entry?;
            let ty = entry.file_type()?;
            entries.push((entry.file_name(), ty.is_file(), ty.is_dir()));
        }
        entries.sort_unstable();
        for (name, file, dir) in entries {
            digest.update(name.as_encoded_bytes());
            digest.update([0, file as u8, dir as u8]);
        }
    }
    Ok(format!("{:x}", digest.finalize()))
}

pub struct FingerprintTask {
    path: PathBuf,
    content: bool,
}

impl Task for FingerprintTask {
    type Output = String;
    type JsValue = String;
    fn compute(&mut self) -> Result<String> {
        fingerprint(&self.path, self.content).map_err(cache_error)
    }
    fn resolve(&mut self, _: Env, output: String) -> Result<String> {
        Ok(output)
    }
}

#[napi]
pub fn fingerprint_input(path: String, content: bool) -> AsyncTask<FingerprintTask> {
    AsyncTask::new(FingerprintTask {
        path: path.into(),
        content,
    })
}

#[test]
fn distinguishes_path_presence_membership_and_content() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("input");
    let empty = fingerprint(dir.path(), true).unwrap();
    assert_eq!(fingerprint(&file, false).unwrap(), "missing");
    fs::write(&file, b"one").unwrap();
    let full = fingerprint(dir.path(), true).unwrap();
    let content = fingerprint(&file, true).unwrap();
    let path = fingerprint(&file, false).unwrap();
    assert_ne!(empty, full);
    assert_eq!(content, source_digest(&file, b"one").unwrap());
    fs::write(&file, b"two").unwrap();
    assert_eq!(full, fingerprint(dir.path(), true).unwrap());
    assert_eq!(path, fingerprint(&file, false).unwrap());
    assert_ne!(content, fingerprint(&file, true).unwrap());
}
