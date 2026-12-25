-- | The hledger command-line executable, unchanged: what hledger's own
-- app/hledger-cli.hs runs. Built as a WASI command module, it is the app's
-- fallback engine when the reactor (src/Bindings.hs) can't be used.
module Main (main) where

import qualified Hledger.Cli (main)

main :: IO ()
main = Hledger.Cli.main
