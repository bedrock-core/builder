use napi::bindgen_prelude::{Buffer, Error, Result};
use napi_derive::napi;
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
