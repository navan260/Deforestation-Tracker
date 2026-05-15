import ee
import traceback
try:
    print("Trying ee.Initialize()...")
    ee.Initialize()
    print("Success")
except Exception as e:
    print("Failed")
    traceback.print_exc()
